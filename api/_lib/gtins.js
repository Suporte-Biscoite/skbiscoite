// api/_lib/gtins.js — GTIN-13 na GS1 (CNP) para produtos NOVOS das solicitações e para a tela "GTIN rápido" (em massa).
// Regras: só cria com GS1_ATIVO=1; nunca cria dois GTINs para o mesmo código (e ambiente); o GTIN nasce INATIVO;
// nenhum GTIN é criado para solicitação de teste; se a GS1 não responder, o estado fica "incerto" e uma pessoa confere no CNP.
import { sql as sqlPadrao } from './db.js';
import { criarGtin13, ErroGs1, gs1Ativo, gs1Configurado, gs1Producao } from './gs1.js';
import { buscarTarefa, listarComentarios } from './clickup.js';
import { comentarResultado } from './solicitacoes.js';
import { lerTarefaClickUp } from '../../src/lib/solicitacoes.js';
import { corpoDeEan, lerLinhasDeGtin, soDigitos } from '../../src/lib/gtins.js';
import { alterarProdutoOmie, consultarProdutoOmie } from './omie.js';

export const ambienteGs1 = () => (gs1Producao() ? 'producao' : 'homologacao');
export const TENTATIVAS_AUTOMATICAS = 3;
const log = (sql, solicitacaoId, usuario, acao, detalhe) => sql`INSERT INTO solicitacoes_log (solicitacao_id, usuario, acao, detalhe) VALUES (${solicitacaoId ?? null}, ${usuario}, ${acao}, ${JSON.stringify(detalhe)}::jsonb)`;

export function estadoDaGs1() {
  return { ativa: gs1Ativo(), configurada: gs1Configurado(), ambiente: ambienteGs1() };
}

export const listarGtins = (sql = sqlPadrao) => sql`SELECT id, codigo, descricao, ambiente, gtin, situacao_gs1, estado, origem, solicitacao_id, avisos, tentativas, erro, criado_por, criado_em, omie_ean_em, omie_ean_erro, analise, analisado_em, ativado_em FROM gtins ORDER BY id DESC LIMIT 200`;

// Grava o GTIN no campo EAN do produto no Omie (só o EAN muda). Nunca sobrescreve um EAN diferente que já esteja lá. Não lança erro: guarda o resultado.
export async function gravarGtinNoOmie(sql, id, { consultar = consultarProdutoOmie, alterar = alterarProdutoOmie, permitirTeste = false } = {}) {
  const [g] = await sql`SELECT id, codigo, gtin, estado, omie_ean_em, ambiente FROM gtins WHERE id = ${id}`;
  if (!g || g.estado !== 'criado' || !g.gtin) return { ok: false, erro: 'GTIN ainda não criado.' };
  if (g.omie_ean_em) return { ok: true, jaFeito: true };
  if (g.ambiente !== 'producao' && !permitirTeste) return { ok: false, erro: 'GTIN de teste (homologação) não é gravado no Omie.' };
  try {
    const atual = await consultar({ codigo: g.codigo });
    const ean = soDigitos(atual.ean);
    if (ean && ean !== g.gtin) throw new Error(`O Omie já tem outro EAN neste produto (${atual.ean}). Não sobrescrevi.`);
    if (!ean) {
      await alterar(corpoDeEan(atual, g.gtin));
      // Parâmetros diferentes da primeira consulta: o Omie bloqueia chamadas idênticas em sequência ("consumo redundante").
      const depois = await consultar({ codigo_produto: Number(atual.codigo_produto) });
      if (soDigitos(depois.ean) !== g.gtin) throw new Error('O Omie respondeu, mas o EAN não ficou gravado. Confira no Omie.');
    }
    await sql`UPDATE gtins SET omie_ean_em = now(), omie_ean_erro = NULL WHERE id = ${id}`;
    await log(sql, null, 'sistema', 'gtin-gravado-no-omie', { codigo: g.codigo, gtin: g.gtin });
    return { ok: true };
  } catch (e) {
    const msg = String(e.message).replace(/\s+/g, ' ').slice(0, 300);
    await sql`UPDATE gtins SET omie_ean_erro = ${msg} WHERE id = ${id}`;
    await log(sql, null, 'sistema', 'gtin-omie-falhou', { codigo: g.codigo, erro: msg });
    return { ok: false, erro: msg };
  }
}

// Cria (uma vez) o GTIN-13 de um código. Devolve { estado, gtin?, jaExistia?, erro? }.
export async function criarGtinDoProduto(sql, { codigo, descricao, origem = 'manual', solicitacaoId = null, usuario = 'sistema', maxTentativas = null }, { criar = criarGtin13 } = {}) {
  const ambiente = ambienteGs1();
  const [nova] = await sql`INSERT INTO gtins (codigo, descricao, ambiente, estado, origem, solicitacao_id, criado_por, tentativas)
    VALUES (${codigo}, ${descricao}, ${ambiente}, 'criando', ${origem}, ${solicitacaoId}, ${usuario}, 1) ON CONFLICT (codigo, ambiente) DO NOTHING RETURNING id`;
  let id = nova?.id;
  if (!id) {
    const [atual] = await sql`SELECT id, estado, gtin, tentativas, erro FROM gtins WHERE codigo = ${codigo} AND ambiente = ${ambiente}`;
    if (atual.estado === 'criado') return { estado: 'criado', gtin: atual.gtin, jaExistia: true, id: atual.id };
    // Só uma falha confirmada (a GS1 recusou) pode ser repetida. "criando" e "incerto" esperam uma pessoa.
    if (atual.estado !== 'erro') return { estado: atual.estado, erro: atual.erro || 'Outra criação está em andamento ou ficou incerta: confira no site do CNP.' };
    if (maxTentativas && atual.tentativas >= maxTentativas) return { estado: 'erro', erro: `${atual.erro || 'Falhou.'} (já tentou ${atual.tentativas} vezes: use "Tentar de novo" na tela de GTIN)` };
    const [trava] = await sql`UPDATE gtins SET estado = 'criando', tentativas = tentativas + 1, erro = NULL, descricao = ${descricao}, atualizado_em = now() WHERE id = ${atual.id} AND estado = 'erro' RETURNING id`;
    if (!trava) return { estado: 'criando', erro: 'Outra criação está em andamento.' };
    id = trava.id;
  }
  try {
    const r = await criar({ descricao, sku: codigo });
    await sql`UPDATE gtins SET estado = 'criado', gtin = ${r.gtin}, situacao_gs1 = ${r.status}, avisos = ${JSON.stringify(r.avisos)}::jsonb, erro = NULL, atualizado_em = now() WHERE id = ${id}`;
    await log(sql, solicitacaoId, usuario, 'gtin-criado', { codigo, gtin: r.gtin, ambiente });
    return { estado: 'criado', gtin: r.gtin, avisos: r.avisos, id };
  } catch (e) {
    const incerto = e instanceof ErroGs1 ? e.incerto : false;
    const msg = String(e.message).replace(/\s+/g, ' ').slice(0, 300);
    await sql`UPDATE gtins SET estado = ${incerto ? 'incerto' : 'erro'}, erro = ${msg}, atualizado_em = now() WHERE id = ${id}`;
    await log(sql, solicitacaoId, usuario, 'gtin-falhou', { codigo, erro: msg, incerto });
    return { estado: incerto ? 'incerto' : 'erro', erro: msg };
  }
}

// A pessoa conferiu no CNP e quer liberar (apagar o registro de "erro/incerto") para tentar de novo, ou informar que já existe.
export async function descartarGtin(sql, usuario, id) {
  const [g] = await sql`DELETE FROM gtins WHERE id = ${id} AND estado IN ('erro', 'incerto', 'criando') RETURNING codigo, ambiente, estado`;
  if (!g) throw new Error('Só dá para liberar um GTIN com erro ou incerto.');
  await log(sql, null, usuario.email, 'gtin-liberado', g);
  return { liberado: true };
}

// ---------- Tela "GTIN rápido" (em massa) ----------
// Prévia: só LÊ o catálogo local e a lista de GTINs. Nada é criado.
export async function proporGtins(sql, texto) {
  const linhas = lerLinhasDeGtin(texto);
  if (!linhas.length) throw new Error('Cole pelo menos um código (um por linha, opcionalmente "código; nome").');
  const ambiente = ambienteGs1();
  const saida = [];
  for (const l of linhas) {
    if (l.erro) { saida.push({ linha: l.linha, original: l.original, estado: 'invalida', avisos: [l.erro] }); continue; }
    const [p] = await sql`SELECT codigo, descricao, inativo FROM omie_produtos WHERE codigo = ${l.codigo}`;
    const [g] = await sql`SELECT gtin, estado, erro FROM gtins WHERE codigo = ${l.codigo} AND ambiente = ${ambiente}`;
    const descricao = l.nome || p?.descricao || '';
    const avisos = [];
    let estado = 'pronta';
    if (!p) { estado = 'invalida'; avisos.push('Este código não está no catálogo do Omie do sistema. Confira o código (ou sincronize o catálogo).'); }
    else if (!descricao) { estado = 'invalida'; avisos.push('O produto não tem descrição.'); }
    if (g?.estado === 'criado') { estado = 'ja_tem'; avisos.push(`Já tem GTIN: ${g.gtin}.`); }
    else if (g && estado === 'pronta' && g.estado !== 'erro') { estado = 'invalida'; avisos.push('Há uma criação incerta para este código: confira no site do CNP e use "Liberar" no histórico.'); }
    if (p?.inativo && estado === 'pronta') avisos.push('Atenção: o produto está inativo no Omie.');
    saida.push({ linha: l.linha, codigo: l.codigo, descricao, estado, gtin: g?.gtin ?? null, avisos });
  }
  return { ambiente, linhas: saida };
}

// Cria os GTINs da prévia aprovada (um por vez; para quando o tempo acaba — é só repetir, o que já foi criado é pulado).
export async function criarGtinsEmMassa(sql, usuario, itens, { criar = criarGtin13, orcamentoMs = 40000, esperaMs = 300, omie = {} } = {}) {
  if (!gs1Ativo()) throw new Error('A criação de GTIN está desligada no servidor (GS1_ATIVO).');
  if (!gs1Configurado()) throw new Error('As credenciais da GS1 não estão configuradas no servidor.');
  if (!Array.isArray(itens) || itens.length === 0 || itens.length > 50) throw new Error('Escolha de 1 a 50 códigos.');
  const inicio = Date.now();
  const resultado = [];
  for (const it of itens) {
    const codigo = String(it.codigo ?? '').trim();
    if (Date.now() - inicio > orcamentoMs) { resultado.push({ codigo, estado: 'pendente', erro: 'Tempo da rodada acabou: repita para continuar.' }); continue; }
    const [p] = await sql`SELECT codigo, descricao FROM omie_produtos WHERE codigo = ${codigo}`;
    if (!p) { resultado.push({ codigo, estado: 'erro', erro: 'Código fora do catálogo.' }); continue; }
    const descricao = String(it.nome || '').trim() || p.descricao;
    const r = await criarGtinDoProduto(sql, { codigo, descricao, origem: 'manual', usuario: usuario.email, maxTentativas: null }, { criar });
    if (r.estado === 'criado') { const o = await gravarGtinNoOmie(sql, r.id, omie); r.omie = o.ok ? 'gravado' : o.erro; }
    resultado.push({ codigo, ...r });
    if (r.estado === 'criado' && !r.jaExistia && esperaMs) await new Promise((ok) => setTimeout(ok, esperaMs));
  }
  return resultado;
}

// ---------- Solicitações: produtos NOVOS com "Tipo de EAN" = GTIN-13 ----------
export const querGtin13 = (tipoEan) => /13/.test(String(tipoEan ?? ''));

export function textoDoComentarioGtin(id, linhas) {
  const marca = `GTIN-13 gerado pelo SKBiscoitê (solicitação #${id})`;
  return { marca, texto: `${marca}\nCadastrado no CNP da GS1 como INATIVO (falta imagem e peso para ativar).\n\n${linhas.map((l) => `${l.gtin} - ${l.codigo} - ${l.descricao}`).join('\n')}` };
}

// Roda o passo de GTIN de uma solicitação com todos os códigos criados. Idempotente.
// Devolve { aplica, completo }: enquanto "aplica && !completo", a tarefa não é finalizada nem a solicitação concluída.
export async function processarGtinsDaSolicitacao(sql, id, { criar = criarGtin13, enviar = comentarResultado, existentes = listarComentarios, buscar = buscarTarefa, omie = {} } = {}) {
  const [s] = await sql`SELECT id, status, origem, tipo_ean, clickup_task_id, gtin_comentado_em, gtin_erro FROM solicitacoes WHERE id = ${id}`;
  const real = criar === criarGtin13;
  if (!s || !gs1Ativo() || s.status === 'concluida' || (s.origem === 'teste' && real)) return { aplica: false, completo: true };
  let tipoEan = s.tipo_ean;
  if (tipoEan === null && s.origem !== 'teste') {
    // Solicitação anterior a este recurso: lê o campo na tarefa do ClickUp uma vez e guarda ('' = não pediu GTIN).
    try { tipoEan = lerTarefaClickUp(await buscar(s.clickup_task_id)).tipoEan || ''; await sql`UPDATE solicitacoes SET tipo_ean = ${tipoEan} WHERE id = ${id}`; } catch { return { aplica: false, completo: true, adiado: true }; }
  }
  if (!querGtin13(tipoEan)) return { aplica: false, completo: true };
  if (s.gtin_comentado_em) return { aplica: true, completo: true };

  const itens = await sql`SELECT i.codigo_gerado AS codigo, i.descricao FROM solicitacao_itens i LEFT JOIN cadastros c ON c.id = i.cadastro_id
    WHERE i.solicitacao_id = ${id} AND i.incluido AND i.codigo_gerado IS NOT NULL AND COALESCE(c.acao, '') <> 'JaCadastrado' ORDER BY i.ordem`;
  if (!itens.length) { await sql`UPDATE solicitacoes SET gtin_comentado_em = now() WHERE id = ${id} AND gtin_comentado_em IS NULL`; return { aplica: true, completo: true }; }
  const feitos = [], falhas = [];
  for (const i of itens) {
    const r = await criarGtinDoProduto(sql, { codigo: i.codigo, descricao: i.descricao, origem: 'solicitacao', solicitacaoId: id, maxTentativas: TENTATIVAS_AUTOMATICAS }, { criar });
    if (r.estado === 'criado') { feitos.push({ codigo: i.codigo, descricao: i.descricao, gtin: r.gtin }); await gravarGtinNoOmie(sql, r.id, omie); } // falha no Omie não trava: aparece na tela de GTIN
    else falhas.push(`${i.codigo}: ${r.erro || r.estado}`);
  }
  if (falhas.length) {
    const msg = falhas.join(' | ').slice(0, 400);
    await sql`UPDATE solicitacoes SET gtin_erro = ${msg} WHERE id = ${id}`;
    return { aplica: true, completo: false, erro: msg };
  }
  const { marca, texto } = textoDoComentarioGtin(id, feitos);
  const [trava] = await sql`UPDATE solicitacoes SET gtin_comentado_em = now() WHERE id = ${id} AND gtin_comentado_em IS NULL RETURNING id`;
  if (!trava) return { aplica: true, completo: true };
  try {
    if (s.gtin_erro && s.origem !== 'teste') {
      const r = await existentes(s.clickup_task_id).catch(() => ({ comments: [] }));
      if ((r.comments || []).some((c) => String(c.comment_text ?? '').includes(marca))) { await sql`UPDATE solicitacoes SET gtin_erro = NULL WHERE id = ${id}`; return { aplica: true, completo: true }; }
    }
    const r = await enviar(sql, id, texto);
    if (!r.enviado) { await sql`UPDATE solicitacoes SET gtin_comentado_em = NULL, gtin_erro = ${r.motivo ?? 'Comentário do GTIN não enviado.'} WHERE id = ${id}`; return { aplica: true, completo: false, erro: r.motivo }; }
    await sql`UPDATE solicitacoes SET gtin_erro = NULL WHERE id = ${id}`;
    await log(sql, id, 'sistema', 'gtin-comentou-no-clickup', { gtins: feitos.map((f) => f.gtin) });
    return { aplica: true, completo: true };
  } catch (e) {
    const msg = String(e.message).slice(0, 300);
    await sql`UPDATE solicitacoes SET gtin_comentado_em = NULL, gtin_erro = ${msg} WHERE id = ${id}`;
    return { aplica: true, completo: false, erro: msg };
  }
}
