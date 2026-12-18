// api/_lib/lacunas.js — rotina de "lacunas": o que ficou pela metade no sistema.
// analisarLacunas só LÊ (barato, roda ao abrir o Início). repararLacunas roda no agendador de 5 minutos e só refaz o que é
// seguro e idempotente (hoje: preencher a planilha de cadastro que falhou). Nada aqui cria produto, GTIN nem mexe em estoque.
import { sql as sqlPadrao } from './db.js';
import { gravarEstado, lerEstado } from './catalogo.js';
import { planilhaAtiva, registrarNaPlanilha } from './planilha.js';
import { gs1Ativo, gs1Producao } from './gs1.js';

const CHAVE_DESDE = 'planilha_desde';
const PARADA_MIN = 30;
const GTIN_INATIVO_DIAS = 3;

// A planilha só é "cobrada" para pedidos aprovados depois que ela foi ligada (o que veio antes foi lançado à mão).
async function desdePlanilha(sql, { criar = false } = {}) {
  const e = await lerEstado(sql, CHAVE_DESDE);
  if (e?.em) return e.em;
  if (!criar) return null;
  const agora = new Date().toISOString();
  await gravarEstado(sql, CHAVE_DESDE, { em: agora });
  return agora;
}

const pendentesDaPlanilha = (sql, desde, origens) => sql`SELECT s.id, s.titulo, array_agg(i.codigo_gerado ORDER BY i.ordem) AS codigos
  FROM solicitacoes s JOIN solicitacao_itens i ON i.solicitacao_id = s.id LEFT JOIN cadastros c ON c.id = i.cadastro_id
  WHERE s.status = 'concluida' AND s.planilha_em IS NULL AND s.origem = ANY(${origens}) AND s.na_fila_em >= ${desde}::timestamptz
    AND i.incluido AND i.codigo_gerado ~ '^(30|40)' AND COALESCE(c.acao, '') <> 'JaCadastrado'
    AND NOT EXISTS (SELECT 1 FROM planilha_linhas p WHERE p.codigo = i.codigo_gerado)
  GROUP BY s.id, s.titulo ORDER BY s.id LIMIT 20`;

const ORDEM = { alta: 0, media: 1, baixa: 2 };

export async function analisarLacunas(sql = sqlPadrao, { origens = ['clickup'], planilha = planilhaAtiva(), gs1 = gs1Ativo(), desde: desdeFixo = null } = {}) {
  const lacunas = [];
  const add = (id, gravidade, titulo, oQueFazer, itens, ir = null) => { if (itens.length) lacunas.push({ id, gravidade, titulo, oQueFazer, itens, ir }); };

  const presas = await sql`SELECT id, titulo, status, (EXTRACT(EPOCH FROM (now() - atualizado_em)) / 60)::int AS minutos FROM solicitacoes
    WHERE rota <> 'alteracao' AND origem = ANY(${origens}) AND status IN ('na_fila', 'processando') AND atualizado_em < now() - make_interval(mins => ${PARADA_MIN}) ORDER BY atualizado_em LIMIT 10`;
  add('presas', 'alta', 'Pedidos parados no meio do caminho', 'Abra o pedido em Solicitações e use "Tentar de novo" na etapa que está com problema.',
    presas.map((p) => ({ texto: `${p.titulo} (parado há ${p.minutos} min)`, solicitacao: p.id })), 'solicitacoes');

  const semComentario = await sql`SELECT id, titulo FROM solicitacoes WHERE status = 'concluida' AND origem = ANY(${origens}) AND comentado_em IS NULL
    AND recebido_em > now() - interval '30 days' AND atualizado_em < now() - make_interval(mins => ${PARADA_MIN}) ORDER BY id LIMIT 10`;
  add('sem-comentario', 'alta', 'Códigos criados, mas a tarefa do ClickUp não recebeu o comentário', 'Abra o pedido e tente de novo a etapa do comentário.',
    semComentario.map((p) => ({ texto: p.titulo, solicitacao: p.id })), 'solicitacoes');

  const semStatus = await sql`SELECT id, titulo FROM solicitacoes WHERE status = 'concluida' AND origem = ANY(${origens}) AND status_erro IS NOT NULL ORDER BY id DESC LIMIT 10`;
  add('sem-status', 'media', 'A tarefa do ClickUp não mudou de status', 'Abra o pedido e tente de novo a etapa do status.', semStatus.map((p) => ({ texto: p.titulo, solicitacao: p.id })), 'solicitacoes');

  if (planilha) {
    const desde = desdeFixo ?? await desdePlanilha(sql);
    if (desde) {
      const pend = await pendentesDaPlanilha(sql, desde, origens);
      add('planilha', 'media', 'Produtos 300/400 que ainda não entraram na planilha de cadastro', 'O sistema tenta de novo sozinho a cada 5 minutos. Se continuar, veja o erro no pedido (pode ser o acesso à planilha).',
        pend.map((p) => ({ texto: `${p.titulo}: ${p.codigos.join(', ')}`, solicitacao: p.id })), 'solicitacoes');
    }
  }

  if (gs1) {
    const ambiente = gs1Producao() ? 'producao' : 'homologacao';
    const comErro = await sql`SELECT codigo, estado, solicitacao_id FROM gtins WHERE ambiente = ${ambiente} AND estado IN ('erro', 'incerto') ORDER BY id DESC LIMIT 10`;
    add('gtin-erro', 'alta', 'GTIN com erro ou resultado incerto', 'Abra GTIN rápido. Se estiver "incerto", confira no CNP da GS1 antes de liberar (a GS1 não permite apagar GTIN).',
      comErro.map((g) => ({ texto: `${g.codigo} (${g.estado})`, solicitacao: g.solicitacao_id })), 'gtin');
    const semEan = await sql`SELECT codigo, gtin FROM gtins WHERE ambiente = ${ambiente} AND estado = 'criado' AND omie_ean_em IS NULL ORDER BY id DESC LIMIT 10`;
    add('gtin-sem-ean', 'media', 'GTIN criado, mas ainda não gravado no produto do Omie', 'Abra GTIN rápido e use "Tentar de novo" no Omie.', semEan.map((g) => ({ texto: `${g.codigo} → ${g.gtin}` })), 'gtin');
    const inativos = await sql`SELECT codigo, gtin, (EXTRACT(EPOCH FROM (now() - criado_em)) / 86400)::int AS dias FROM gtins
      WHERE ambiente = ${ambiente} AND estado = 'criado' AND situacao_gs1 IS DISTINCT FROM 'ACTIVE' AND criado_em < now() - make_interval(days => ${GTIN_INATIVO_DIAS}) ORDER BY criado_em LIMIT 10`;
    add('gtin-inativo', 'alta', `GTINs inativos há mais de ${GTIN_INATIVO_DIAS} dias (travam o faturamento)`, 'Abra GTIN rápido, confira o que falta e ative na GS1.', inativos.map((g) => ({ texto: `${g.codigo} → ${g.gtin} (${g.dias} dias)` })), 'gtin');
  }

  const estado = await lerEstado(sql);
  if (!estado?.completo) add('catalogo', 'alta', 'O espelho do catálogo do Omie está incompleto', 'Abra a tela de Cadastro e conclua a sincronização do catálogo.', [{ texto: 'Sem catálogo completo o sistema não enxerga produtos já cadastrados.' }]);
  else if (Date.now() - new Date(estado._atualizado_em).getTime() > 30 * 60000) add('catalogo-velho', 'media', 'O espelho do catálogo do Omie está desatualizado', 'O agendador atualiza sozinho. Se continuar, o Omie pode estar fora do ar.', [{ texto: `Última atualização: ${new Date(estado._atualizado_em).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}` }]);

  const testes = await sql`SELECT codigo, descricao FROM omie_produtos WHERE inativo = false AND descricao ILIKE 'TESTE - N_O USAR%' ORDER BY codigo LIMIT 20`;
  add('produtos-teste', 'baixa', 'Produtos de teste ainda ativos no Omie', 'Inative no Omie e no Nexaas para não aparecerem em vendas e relatórios.', testes.map((p) => ({ texto: `${p.codigo} ${p.descricao}` })));

  return lacunas.sort((a, b) => ORDEM[a.gravidade] - ORDEM[b.gravidade]);
}

// Só refaz o que é seguro e idempotente, no máximo 3 de cada por rodada:
// - planilha de cadastro (só células vazias);
// - EAN no Omie de GTIN já criado e ainda NÃO tentado (nunca sobrescreve EAN diferente; quem deu erro fica para uma pessoa, pelo botão em GTIN rápido).
export async function repararLacunas(sql = sqlPadrao, { registrar = registrarNaPlanilha, ativa = planilhaAtiva(), origens = ['clickup'], desde: desdeFixo = null, gs1 = gs1Ativo(), gravar = null } = {}) {
  const resumo = { planilha: 0, ean: 0 };
  if (ativa) {
    const desde = desdeFixo ?? await desdePlanilha(sql, { criar: true });
    const pend = await pendentesDaPlanilha(sql, desde, origens);
    for (const p of pend.slice(0, 3)) {
      const r = await registrar(sql, p.id).catch(() => null);
      if (r?.completo) resumo.planilha++;
    }
  }
  if (gs1) {
    const gravarEan = gravar ?? (await import('./gtins.js')).gravarGtinNoOmie;
    const ambiente = gs1Producao() ? 'producao' : 'homologacao';
    const faltam = await sql`SELECT id FROM gtins WHERE ambiente = ${ambiente} AND estado = 'criado' AND gtin IS NOT NULL AND omie_ean_em IS NULL AND omie_ean_erro IS NULL ORDER BY id LIMIT 3`;
    for (const g of faltam) {
      const r = await gravarEan(sql, g.id).catch(() => null);
      if (r?.ok) resumo.ean++;
    }
  }
  return resumo;
}
