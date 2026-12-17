// api/_lib/planilha.js — preenche a "Planilha de cadastro" (Google Sheets) quando um produto FINAL (300 ou 400) ganha código.
// Preenche só células vazias: status EM PROCESSO, código, nome, solicitante, data e produção (interna/externa).
// Desligado por padrão: PLANILHA_ATIVA=1 + conta de serviço do Google com acesso de editor à planilha
// (GOOGLE_SA_EMAIL, GOOGLE_SA_KEY, PLANILHA_ID). Falha aqui nunca atrasa os códigos nem a tarefa.
import crypto from 'node:crypto';
import { sql as sqlPadrao } from './db.js';
import { celulasParaPreencher, dataDaPlanilha, escolherLinha, producaoDoCodigo } from '../../src/lib/planilha.js';

const ABA = 'CADASTRO GERAL';
const PRIMEIRA = 3; // linhas 1 e 2 são o cabeçalho
export const planilhaAtiva = () => process.env.PLANILHA_ATIVA === '1' && !!process.env.GOOGLE_SA_EMAIL && !!process.env.GOOGLE_SA_KEY && !!process.env.PLANILHA_ID;

let token = null;
async function obterToken(f = fetch) {
  if (token && token.expira > Date.now() + 60000) return token.valor;
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const agora = Math.floor(Date.now() / 1000);
  const corpo = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: process.env.GOOGLE_SA_EMAIL, scope: 'https://www.googleapis.com/auth/spreadsheets', aud: 'https://oauth2.googleapis.com/token', iat: agora, exp: agora + 3600 })}`;
  const chave = String(process.env.GOOGLE_SA_KEY).replace(/\\n/g, '\n');
  const assinatura = crypto.createSign('RSA-SHA256').update(corpo).sign(chave, 'base64url');
  const r = await f('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${corpo}.${assinatura}` }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error(`O Google não aceitou a conta de serviço (HTTP ${r.status}).`);
  token = { valor: d.access_token, expira: Date.now() + (d.expires_in || 3600) * 1000 };
  return token.valor;
}

async function api(caminho, opcoes = {}, f = fetch) {
  const r = await f(`https://sheets.googleapis.com/v4/spreadsheets/${process.env.PLANILHA_ID}${caminho}`, { ...opcoes, headers: { Authorization: `Bearer ${await obterToken(f)}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20000) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`A planilha recusou (HTTP ${r.status}): ${String(d.error?.message || '').slice(0, 200)}`);
  return d;
}

export const lerGradeDaPlanilha = async (f) => (await api(`/values/${encodeURIComponent(`${ABA}!A${PRIMEIRA}:K2000`)}`, {}, f)).values || [];
export const escreverCelulas = (celulas, f) => api('/values:batchUpdate', { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data: celulas.map((c) => ({ range: `${ABA}!${c.celula}`, values: [[c.valor]] })) }) }, f);

// Devolve { aplica, completo }. Idempotente: cada código entra uma vez (tabela planilha_linhas é a trava).
export async function registrarNaPlanilha(sql = sqlPadrao, id, { ler = lerGradeDaPlanilha, escrever = escreverCelulas, ativa = planilhaAtiva() } = {}) {
  const [s] = await sql`SELECT id, solicitante, recebido_em, origem, planilha_em FROM solicitacoes WHERE id = ${id}`;
  if (!s || !ativa || s.origem === 'teste' && ler === lerGradeDaPlanilha) return { aplica: false, completo: true };
  if (s.planilha_em) return { aplica: true, completo: true };
  const itens = (await sql`SELECT i.codigo_gerado AS codigo, i.descricao FROM solicitacao_itens i LEFT JOIN cadastros c ON c.id = i.cadastro_id
    WHERE i.solicitacao_id = ${id} AND i.incluido AND i.codigo_gerado IS NOT NULL AND COALESCE(c.acao, '') <> 'JaCadastrado' ORDER BY i.ordem`).filter((i) => producaoDoCodigo(i.codigo));
  if (!itens.length) { await sql`UPDATE solicitacoes SET planilha_em = now() WHERE id = ${id}`; return { aplica: false, completo: true }; }
  try {
    const grade = await ler();
    const usadas = new Set();
    for (const i of itens) {
      const [ja] = await sql`SELECT linha FROM planilha_linhas WHERE codigo = ${i.codigo}`;
      if (ja) continue;
      const item = { codigo: i.codigo, nome: i.descricao, solicitante: s.solicitante, data: dataDaPlanilha(s.recebido_em), producao: producaoDoCodigo(i.codigo) };
      const e = escolherLinha(grade, PRIMEIRA, item, usadas);
      if (!e.jaTem) {
        const celulas = celulasParaPreencher(e, item);
        const [trava] = await sql`INSERT INTO planilha_linhas (codigo, linha, solicitacao_id) VALUES (${i.codigo}, ${e.linha}, ${id}) ON CONFLICT (codigo) DO NOTHING RETURNING codigo`;
        if (!trava) continue;
        try { await escrever(celulas); } catch (erro) { await sql`DELETE FROM planilha_linhas WHERE codigo = ${i.codigo}`; throw erro; }
        usadas.add(e.linha);
      } else await sql`INSERT INTO planilha_linhas (codigo, linha, solicitacao_id) VALUES (${i.codigo}, ${e.linha}, ${id}) ON CONFLICT (codigo) DO NOTHING`;
    }
    await sql`UPDATE solicitacoes SET planilha_em = now(), planilha_erro = NULL WHERE id = ${id}`;
    await sql`INSERT INTO solicitacoes_log (solicitacao_id, usuario, acao, detalhe) VALUES (${id}, 'sistema', 'planilha-preenchida', ${JSON.stringify({ codigos: itens.map((x) => x.codigo) })}::jsonb)`;
    return { aplica: true, completo: true };
  } catch (erro) {
    const msg = String(erro.message).slice(0, 300);
    await sql`UPDATE solicitacoes SET planilha_erro = ${msg} WHERE id = ${id}`;
    return { aplica: true, completo: false, erro: msg };
  }
}
