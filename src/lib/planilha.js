// src/lib/planilha.js — regras puras da "Planilha de cadastro" (aba CADASTRO GERAL): onde cada produto novo entra.
// Colunas: A status, B código, C nome interno, F solicitante, G data de solicitação, K produção. Só produtos finais (300 e 400).
export const normalizarNomePlanilha = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toUpperCase();

// 3xxxxxx = família 300 (externo); 4xxxxxx = família 400 (interno). Outras famílias não entram na planilha.
export function producaoDoCodigo(codigo) {
  const c = String(codigo ?? '');
  if (/^30\d{5}$/.test(c)) return 'EXTERNA';
  if (/^40\d{5}$/.test(c)) return 'INTERNA';
  return null;
}

export const dataDaPlanilha = (d) => new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

// `linhas`: valores de A..K a partir da linha `primeira` (índice 0 = primeira). `usadas`: linhas já escolhidas nesta rodada.
// Devolve { linha, existente } : a linha do próprio nome (sem código ainda) ou a primeira vazia depois do último dado.
export function escolherLinha(linhas, primeira, item, usadas = new Set()) {
  const alvo = normalizarNomePlanilha(item.nome);
  let ultima = -1;
  for (let i = 0; i < linhas.length; i++) {
    const [, b = '', c = ''] = linhas[i];
    if (String(b).trim() || String(c).trim()) ultima = i;
    if (String(b).trim() === String(item.codigo)) return { linha: primeira + i, jaTem: true };
  }
  for (let i = 0; i < linhas.length; i++) {
    const [, b = '', c = ''] = linhas[i];
    if (!String(b).trim() && normalizarNomePlanilha(c) === alvo && !usadas.has(primeira + i)) return { linha: primeira + i, existente: true, linhaValores: linhas[i] };
  }
  let linha = primeira + ultima + 1;
  while (usadas.has(linha)) linha++;
  return { linha, existente: false, linhaValores: [] };
}

// Só preenche o que está vazio (nunca apaga nem troca o que a equipe já digitou).
export function celulasParaPreencher(escolha, item) {
  const v = escolha.linhaValores || [];
  const vazio = (i) => !String(v[i] ?? '').trim();
  const col = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'];
  const quero = [[0, 'EM PROCESSO'], [1, String(item.codigo)], [2, item.nome], [5, item.solicitante], [6, item.data], [10, item.producao]];
  return quero.filter(([i, valor]) => valor && vazio(i)).map(([i, valor]) => ({ celula: `${col[i]}${escolha.linha}`, valor }));
}
