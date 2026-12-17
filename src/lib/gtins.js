// src/lib/gtins.js — lê o texto colado na tela "GTIN rápido": um código por linha, com nome opcional ("código; nome").
// Sem nome, vale a descrição do produto no Omie. Aceita também duas colunas coladas de uma planilha (tab).
export const MAX_LINHAS_GTIN = 50;

export function lerLinhasDeGtin(texto) {
  const brutas = String(texto ?? '').split(/\r?\n/).map((l, i) => ({ linha: i + 1, original: l })).filter((l) => l.original.trim());
  const vistos = new Set();
  const saida = [];
  for (const { linha, original } of brutas) {
    const t = original.trim();
    const corte = t.search(/[;\t]/);
    let codigo, nome;
    if (corte >= 0) { codigo = t.slice(0, corte).trim(); nome = t.slice(corte + 1).trim(); }
    else { const [c, ...resto] = t.split(/\s+/); codigo = c; nome = resto.join(' '); }
    nome = nome.replace(/\s+/g, ' ');
    if (saida.length >= MAX_LINHAS_GTIN) { saida.push({ linha, original, erro: `Passou do limite de ${MAX_LINHAS_GTIN} linhas por vez.` }); continue; }
    if (!/^[A-Za-z0-9._-]{1,30}$/.test(codigo)) { saida.push({ linha, original, erro: 'Não achei um código válido no começo da linha.' }); continue; }
    if (vistos.has(codigo)) { saida.push({ linha, original, codigo, erro: 'Código repetido na lista.' }); continue; }
    vistos.add(codigo);
    saida.push({ linha, original, codigo, nome });
  }
  return saida;
}
