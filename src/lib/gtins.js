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

// AlterarProduto do Omie para gravar só o EAN: reenvia o que já estava (como na renomeação) e troca apenas o "ean".
const MANTER_OMIE = ['codigo_produto', 'codigo', 'descricao', 'unidade', 'ncm', 'valor_unitario', 'codigo_familia', 'tipoItem'];
export const corpoDeEan = (atual, gtin) => ({ ...Object.fromEntries(MANTER_OMIE.filter((k) => atual[k] !== undefined && atual[k] !== null).map((k) => [k, atual[k]])), ean: String(gtin) });
export const soDigitos = (s) => String(s ?? '').replace(/\D/g, '');

// O que a GS1 exige para ATIVAR (visto na prática): imagem destaque, peso bruto, conteúdo líquido, altura e largura.
export const REQUISITOS_ATIVACAO = [
  { chave: 'imagem', rotulo: 'Imagem do produto (link público)' },
  { chave: 'pesoBruto', rotulo: 'Peso bruto (kg)' },
  { chave: 'conteudoLiquido', rotulo: 'Conteúdo líquido (kg)' },
  { chave: 'altura', rotulo: 'Altura (cm)' },
  { chave: 'largura', rotulo: 'Largura (cm)' },
];
export function pendenciasDeAtivacao(p) {
  const n = (v) => Number(v) > 0;
  const faltando = [];
  if (!(p.referencedFileInformations || []).some((a) => a.uniformResourceIdentifier && (a.featuredFile || a.referencedFileTypeCode === 'PRODUCT_IMAGE'))) faltando.push('imagem');
  if (!n(p.tradeItemWeight?.grossWeight?.value)) faltando.push('pesoBruto');
  if (!n(p.tradeItemMeasurements?.netContent?.value)) faltando.push('conteudoLiquido');
  if (!n(p.tradeItemMeasurements?.height?.value)) faltando.push('altura');
  if (!n(p.tradeItemMeasurements?.width?.value)) faltando.push('largura');
  return faltando;
}
// Lê um número digitado (aceita vírgula). Vazio ou inválido = 0.
export const lerNumero = (v) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) && n > 0 ? n : 0; };
// Número de gramas digitado -> quilos (a tela pede gramas, a GS1 quer kg).
export const gramasParaKg = (g) => Math.round(lerNumero(g)) / 1000;
