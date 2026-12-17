// api/_lib/gs1.js — GS1 Brasil (Cadastro Nacional de Produtos, CNP): cria GTIN-13 INATIVO (laranja) para um produto.
// Ambiente: GS1_AMBIENTE=producao usa a GS1 de verdade (consome numeração); qualquer outro valor usa a homologação (teste).
// Desligado por padrão: só funciona com GS1_ATIVO=1 (a tela de GTIN em massa e o fluxo das solicitações respeitam isso).
// Segredos (nunca no código): GS1_CLIENT_ID, GS1_CLIENT_SECRET, GS1_LOGIN, GS1_SENHA, GS1_CAD.

export const gs1Ativo = () => process.env.GS1_ATIVO === '1';
export const gs1Producao = () => String(process.env.GS1_AMBIENTE || '').toLowerCase() === 'producao';
const base = () => (gs1Producao() ? 'https://api.gs1br.org' : 'https://api-hml.gs1br.org');
export const gs1Configurado = () => ['GS1_CLIENT_ID', 'GS1_CLIENT_SECRET', 'GS1_LOGIN', 'GS1_SENHA', 'GS1_CAD'].every((k) => !!process.env[k]);

// Valores combinados com a área (bolacha): NCM, CEST e GPC "Bolachas/Biscoitos (Perecíveis)".
export const PADRAO_GS1 = { marca: 'BISCOITÊ', ncm: '1905.90.20', cest: '17.052.00', gpc: '10000160', pais: '076' };
export const MAX_DESCRICAO_GS1 = 200;

export class ErroGs1 extends Error {
  constructor(msg, { status = 0, incerto = false } = {}) { super(msg); this.status = status; this.incerto = incerto; }
}

let token = null; // { valor, expira } — o token dura 3 horas; renovamos com folga
const reinicia = () => { token = null; };
export const _limparTokenGs1 = reinicia;

async function http(url, opcoes, f = fetch) {
  try {
    return await f(url, { ...opcoes, signal: AbortSignal.timeout(25000) });
  } catch (e) {
    // Sem resposta: não sabemos se a GS1 recebeu o pedido. Quem chama decide o que fazer com "incerto".
    throw new ErroGs1(`Sem resposta da GS1 (${e.name === 'TimeoutError' ? 'demorou demais' : 'falha de rede'}).`, { incerto: true });
  }
}

export async function obterToken(f = fetch) {
  if (token && token.expira > Date.now() + 5 * 60000) return token.valor;
  const id = process.env.GS1_CLIENT_ID, segredo = process.env.GS1_CLIENT_SECRET;
  if (!gs1Configurado()) throw new ErroGs1('As credenciais da GS1 não estão configuradas no servidor.');
  const r = await http(`${base()}/oauth/access-token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', client_id: id, Authorization: `Basic ${Buffer.from(`${id}:${segredo}`).toString('base64')}` },
    body: JSON.stringify({ grant_type: 'password', username: process.env.GS1_LOGIN, password: process.env.GS1_SENHA }),
  }, f);
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new ErroGs1(`A GS1 não aceitou o login (HTTP ${r.status}).`, { status: r.status });
  token = { valor: d.access_token, expira: Date.now() + (Number(d.expires_in) || 10800) * 1000 };
  return token.valor;
}

// Corpo do cadastro (validado na homologação da GS1). Sem imagem e sem peso: o GTIN nasce inativo.
export function montarProdutoGs1({ descricao, sku, agora = new Date(), cad = process.env.GS1_CAD, padrao = PADRAO_GS1 }) {
  const texto = String(descricao ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRICAO_GS1);
  if (!texto) throw new ErroGs1('Falta a descrição do produto.');
  if (!String(sku ?? '').trim()) throw new ErroGs1('Falta o código (SKU) do produto.');
  const nulo = { measurementUnitCode: null, value: null };
  return {
    company: { cad },
    gtinStatusCode: 'INACTIVE',
    gs1TradeItemIdentificationKey: { gs1TradeItemIdentificationKeyCode: 'GTIN_13' },
    tradeItemDescriptionInformationLang: [{ tradeItemDescription: texto, languageCode: 'pt-BR', default: true }],
    referencedFileInformations: [],
    brandNameInformationLang: [{ brandName: padrao.marca, languageCode: 'pt-BR', default: true }],
    additionalTradeItemIdentifications: [{ additionalTradeItemIdentificationTypeCode: 'SKU', additionalTradeItemIdentificationValue: String(sku).trim() }],
    placeOfProductActivity: { countryOfOrigin: { countryCode: padrao.pais, countrySubdivisionCodes: [] } },
    tradeItem: { targetMarket: { targetMarketCountryCodes: [padrao.pais] } },
    tradeItemClassification: {
      gpcCategoryCode: padrao.gpc,
      additionalTradeItemClassifications: [
        { additionalTradeItemClassificationSystemCode: 'NCM', additionalTradeItemClassificationCodeValue: padrao.ncm },
        { additionalTradeItemClassificationSystemCode: 'CEST', additionalTradeItemClassificationCodeValue: padrao.cest },
      ],
    },
    withoutCest: false,
    acceptResponsibility: true,
    shareDataIndicator: true,
    inDevelopmentWithoutFeaturedImage: true,
    inDevelopmentWithoutGrossWeight: true,
    deliveryPurchasingInformation: { startAvailabilityDateTime: agora.toISOString() },
    variableTradeItemInformation: { isTradeItemAVariableUnit: false },
    tradeItemWeight: { grossWeight: { ...nulo }, netWeight: { ...nulo } },
    tradeItemMeasurements: { netContent: { ...nulo } },
  };
}

const cabecalhos = async (f) => ({ 'Content-Type': 'application/json', client_id: process.env.GS1_CLIENT_ID, access_token: await obterToken(f) });

// Cria o GTIN-13 inativo. Devolve { gtin, status, avisos }. Erro de validação da GS1 vira ErroGs1 com a mensagem dela.
export async function criarGtin13(dados, { f = fetch } = {}) {
  const corpo = montarProdutoGs1(dados);
  let r = await http(`${base()}/gs1/v2/products`, { method: 'POST', headers: await cabecalhos(f), body: JSON.stringify(corpo) }, f);
  if (r.status === 401) { reinicia(); r = await http(`${base()}/gs1/v2/products`, { method: 'POST', headers: await cabecalhos(f), body: JSON.stringify(corpo) }, f); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const detalhe = [d.message, ...(d.validations || []).map((v) => v.message || v.code)].filter(Boolean).join(' | ');
    // 5xx: a GS1 pode ter criado mesmo assim; 4xx: não criou.
    throw new ErroGs1(`A GS1 recusou o cadastro (HTTP ${r.status})${detalhe ? `: ${String(detalhe).slice(0, 300)}` : '.'}`, { status: r.status, incerto: r.status >= 500 });
  }
  const gtin = d.product?.gs1TradeItemIdentificationKey?.gtin ?? d.product?.gtin ?? d.gtin;
  if (!gtin) throw new ErroGs1('A GS1 respondeu sem o número do GTIN. Confira no site do CNP antes de tentar de novo.', { status: r.status, incerto: true });
  return { gtin: String(gtin).replace(/\D/g, '').replace(/^0(?=\d{13}$)/, ''), status: d.product?.gtinStatusCode ?? 'INACTIVE', avisos: (d.validations || []).map((v) => v.message || v.code).filter(Boolean) };
}

// Lê um GTIN (para conferir). O GTIN-13 precisa ir com zero à esquerda (14 dígitos).
export async function lerGtin(gtin, { f = fetch } = {}) {
  const g = String(gtin).replace(/\D/g, '').padStart(14, '0');
  const r = await http(`${base()}/gs1/v2/products/${g}`, { headers: await cabecalhos(f) }, f);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new ErroGs1(`Não consegui ler o GTIN na GS1 (HTTP ${r.status}).`, { status: r.status });
  return d.product ?? d;
}

// ---------- Ativação (PATCH): a GS1 troca o produto inteiro, então reenviamos o padrão + o que faltava ----------
// Para ativar a GS1 exige: imagem destaque (ela baixa o arquivo da URL e guarda), peso bruto, conteúdo líquido, altura e largura.
// Peso e conteúdo líquido em KGM; medidas em CMT. A data de lançamento não pode ser anterior a hoje.
export function montarAtualizacaoGs1({ descricao, sku, medidas = {}, imagem = null, imagensAtuais = [], ativar = false, inicio, padrao = PADRAO_GS1 }) {
  const corpo = montarProdutoGs1({ descricao, sku, agora: inicio ?? new Date(Date.now() + 86400000), padrao });
  delete corpo.company;
  corpo.gtinStatusCode = ativar ? 'ACTIVE' : 'INACTIVE';
  const kg = (v) => ({ measurementUnitCode: v > 0 ? 'KGM' : null, value: v > 0 ? Number(v) : null });
  const cm = (v) => ({ measurementUnitCode: v > 0 ? 'CMT' : null, value: v > 0 ? Number(v) : null });
  corpo.tradeItemWeight = { grossWeight: kg(medidas.pesoBrutoKg), netWeight: kg(medidas.pesoLiquidoKg) };
  corpo.tradeItemMeasurements = { netContent: kg(medidas.conteudoLiquidoKg) };
  for (const [chave, v] of [['height', medidas.alturaCm], ['width', medidas.larguraCm], ['depth', medidas.profundidadeCm]]) if (v > 0) corpo.tradeItemMeasurements[chave] = cm(v);
  corpo.inDevelopmentWithoutGrossWeight = !(medidas.pesoBrutoKg > 0);
  const arquivos = imagem
    ? [{ contentDescription: String(descricao).slice(0, 100), fileName: 'produto.jpg', uniformResourceIdentifier: imagem, featuredFile: true, referencedFileTypeCode: 'PRODUCT_IMAGE', languageCode: 'pt-BR', default: true }]
    : imagensAtuais;
  corpo.referencedFileInformations = arquivos;
  corpo.inDevelopmentWithoutFeaturedImage = arquivos.length === 0;
  return corpo;
}

export async function atualizarGtin13(gtin, corpo, { f = fetch } = {}) {
  const g = String(gtin).replace(/\D/g, '').padStart(14, '0');
  let r = await http(`${base()}/gs1/v2/products/${g}`, { method: 'PATCH', headers: await cabecalhos(f), body: JSON.stringify(corpo) }, f);
  if (r.status === 401) { reinicia(); r = await http(`${base()}/gs1/v2/products/${g}`, { method: 'PATCH', headers: await cabecalhos(f), body: JSON.stringify(corpo) }, f); }
  const d = await r.json().catch(() => ({}));
  const detalhe = [d.message, ...(d.validations || []).map((v) => v.message || v.code)].filter(Boolean).join(' | ');
  if (!r.ok) throw new ErroGs1(`A GS1 recusou a atualização (HTTP ${r.status})${detalhe ? `: ${String(detalhe).slice(0, 400)}` : '.'}`, { status: r.status, incerto: r.status >= 500 });
  return { status: d.product?.gtinStatusCode ?? null, avisos: (d.validations || []).map((v) => v.message || v.code).filter(Boolean) };
}
