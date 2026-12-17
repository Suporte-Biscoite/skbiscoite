// api/_lib/gtin-ativacao.js — GTINs inativos travam o faturamento: aqui o sistema descobre o que falta para ativar cada um
// (lendo a GS1), sugere os dados (peso/medidas do Omie, imagem dos anexos do ClickUp) e ativa quando uma pessoa confirma.
import { sql as sqlPadrao } from './db.js';
import { atualizarGtin13, gs1Ativo, lerGtin, montarAtualizacaoGs1 } from './gs1.js';
import { consultarProdutoOmie } from './omie.js';
import { buscarTarefa } from './clickup.js';
import { ambienteGs1 } from './gtins.js';
import { gramasParaKg, lerNumero, pendenciasDeAtivacao } from '../../src/lib/gtins.js';

const log = (sql, solicitacaoId, usuario, acao, detalhe) => sql`INSERT INTO solicitacoes_log (solicitacao_id, usuario, acao, detalhe) VALUES (${solicitacaoId ?? null}, ${usuario}, ${acao}, ${JSON.stringify(detalhe)}::jsonb)`;
const positivo = (v) => (Number(v) > 0 ? Number(v) : null);

// Sugestões que já existem no sistema: peso/medidas cadastrados no Omie e imagens anexadas na tarefa do ClickUp.
async function sugestoes(sql, g, { omie, buscar }) {
  const s = { imagens: [] };
  try {
    const p = await omie({ codigo: g.codigo });
    s.pesoBrutoKg = positivo(p.peso_bruto); s.pesoLiquidoKg = positivo(p.peso_liq);
    s.alturaCm = positivo(p.altura); s.larguraCm = positivo(p.largura); s.profundidadeCm = positivo(p.profundidade);
  } catch { /* sem sugestão do Omie */ }
  if (g.solicitacao_id) {
    try {
      const [sol] = await sql`SELECT clickup_task_id, origem FROM solicitacoes WHERE id = ${g.solicitacao_id}`;
      if (sol && sol.origem !== 'teste') {
        const t = await buscar(sol.clickup_task_id);
        s.imagens = (t.attachments || []).filter((a) => /^image\//.test(a.mimetype || '') || /\.(jpe?g|png)$/i.test(a.title || '')).slice(0, 6).map((a) => ({ titulo: a.title, url: a.url }));
      }
    } catch { /* sem imagens do ClickUp */ }
  }
  return s;
}

// Lê a GS1 e grava, por GTIN, o que falta. Faz poucos por vez (cada um é uma consulta); o botão da tela repete.
export async function analisarGtins(sql = sqlPadrao, { ids = null, max = 8, ler = lerGtin, omie = consultarProdutoOmie, buscar = buscarTarefa, agora = Date.now() } = {}) {
  const ambiente = ambienteGs1();
  const alvo = await sql`SELECT id, codigo, descricao, gtin, solicitacao_id, situacao_gs1 FROM gtins
    WHERE estado = 'criado' AND gtin IS NOT NULL AND ambiente = ${ambiente} AND (${ids}::bigint[] IS NULL OR id = ANY(${ids}::bigint[]))
      AND (${ids}::bigint[] IS NOT NULL OR situacao_gs1 IS DISTINCT FROM 'ACTIVE')
    ORDER BY analisado_em NULLS FIRST, id LIMIT ${max}`;
  const saida = [];
  for (const g of alvo) {
    try {
      const p = await ler(g.gtin);
      const situacao = p.gtinStatusCode ?? g.situacao_gs1;
      const faltando = situacao === 'ACTIVE' ? [] : pendenciasDeAtivacao(p);
      const sug = situacao === 'ACTIVE' ? {} : await sugestoes(sql, g, { omie, buscar });
      const analise = { situacao, faltando, validacoes: (p.validations || []).map((v) => v.message || v.code).filter(Boolean), sugestoes: sug, atuais: { pesoBrutoKg: positivo(p.tradeItemWeight?.grossWeight?.value), conteudoLiquidoKg: positivo(p.tradeItemMeasurements?.netContent?.value), alturaCm: positivo(p.tradeItemMeasurements?.height?.value), larguraCm: positivo(p.tradeItemMeasurements?.width?.value), imagens: (p.referencedFileInformations || []).length } };
      await sql`UPDATE gtins SET situacao_gs1 = ${situacao}, analise = ${JSON.stringify(analise)}::jsonb, analisado_em = to_timestamp(${agora / 1000}), ativado_em = COALESCE(ativado_em, CASE WHEN ${situacao} = 'ACTIVE' THEN now() END) WHERE id = ${g.id}`;
      saida.push({ id: g.id, situacao, faltando });
    } catch (e) {
      await sql`UPDATE gtins SET analisado_em = to_timestamp(${agora / 1000}) WHERE id = ${g.id}`;
      saida.push({ id: g.id, erro: String(e.message).slice(0, 200) });
    }
  }
  return saida;
}

// Preenche o que falta e ativa (uma pessoa confirma na tela). `dados`: gramas e centímetros digitados + link da imagem.
export async function ativarGtin(sql = sqlPadrao, usuario, id, dados, { ler = lerGtin, atualizar = atualizarGtin13, agora = new Date() } = {}) {
  if (!gs1Ativo()) throw new Error('A GS1 está desligada no servidor (GS1_ATIVO).');
  const [g] = await sql`SELECT id, codigo, descricao, gtin, estado, ambiente, solicitacao_id, situacao_gs1 FROM gtins WHERE id = ${id}`;
  if (!g || g.estado !== 'criado') throw new Error('GTIN não encontrado.');
  if (g.ambiente !== ambienteGs1()) throw new Error('Este GTIN é de outro ambiente (teste/produção).');
  if (g.situacao_gs1 === 'ACTIVE') throw new Error('Este GTIN já está ativo.');
  const atual = await ler(g.gtin);
  const medidas = {
    pesoBrutoKg: gramasParaKg(dados.pesoBrutoG) || Number(atual.tradeItemWeight?.grossWeight?.value) || 0,
    pesoLiquidoKg: gramasParaKg(dados.pesoLiquidoG) || Number(atual.tradeItemWeight?.netWeight?.value) || 0,
    conteudoLiquidoKg: gramasParaKg(dados.conteudoLiquidoG) || Number(atual.tradeItemMeasurements?.netContent?.value) || 0,
    alturaCm: lerNumero(dados.alturaCm) || Number(atual.tradeItemMeasurements?.height?.value) || 0,
    larguraCm: lerNumero(dados.larguraCm) || Number(atual.tradeItemMeasurements?.width?.value) || 0,
    profundidadeCm: lerNumero(dados.profundidadeCm) || Number(atual.tradeItemMeasurements?.depth?.value) || 0,
  };
  const imagem = String(dados.imagemUrl ?? '').trim();
  if (imagem && !/^https:\/\/\S+$/i.test(imagem)) throw new Error('O link da imagem precisa começar com https:// e ser público.');
  const imagensAtuais = atual.referencedFileInformations || [];
  const falta = [];
  if (!imagem && !imagensAtuais.length) falta.push('imagem');
  if (!(medidas.pesoBrutoKg > 0)) falta.push('peso bruto');
  if (!(medidas.conteudoLiquidoKg > 0)) falta.push('conteúdo líquido');
  if (!(medidas.alturaCm > 0)) falta.push('altura');
  if (!(medidas.larguraCm > 0)) falta.push('largura');
  if (falta.length) throw new Error(`Ainda falta: ${falta.join(', ')}.`);
  const existente = atual.deliveryPurchasingInformation?.startAvailabilityDateTime;
  const inicio = existente && new Date(existente) > agora ? new Date(existente) : new Date(agora.getTime() + 86400000);
  const corpo = montarAtualizacaoGs1({ descricao: g.descricao, sku: g.codigo, medidas, imagem: imagem || null, imagensAtuais, ativar: true, inicio });
  try {
    const r = await atualizar(g.gtin, corpo);
    const depois = await ler(g.gtin);
    const situacao = depois.gtinStatusCode ?? r.status;
    await sql`UPDATE gtins SET situacao_gs1 = ${situacao}, ativado_em = CASE WHEN ${situacao} = 'ACTIVE' THEN now() ELSE ativado_em END, ativado_por = ${usuario.email}, analise = NULL, analisado_em = NULL, erro = NULL WHERE id = ${id}`;
    await log(sql, g.solicitacao_id, usuario.email, 'gtin-ativado', { codigo: g.codigo, gtin: g.gtin, situacao });
    return { id, situacao, avisos: r.avisos };
  } catch (e) {
    await log(sql, g.solicitacao_id, usuario.email, 'gtin-ativacao-falhou', { codigo: g.codigo, gtin: g.gtin, erro: String(e.message).slice(0, 300) });
    throw e;
  }
}
