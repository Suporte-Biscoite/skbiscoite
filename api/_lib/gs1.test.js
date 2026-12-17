import test from 'node:test';
import assert from 'node:assert/strict';
import { criarGtin13, montarProdutoGs1, _limparTokenGs1, ErroGs1 } from './gs1.js';

const env = { GS1_CLIENT_ID: 'id', GS1_CLIENT_SECRET: 'seg', GS1_LOGIN: 'a@b.c', GS1_SENHA: 'x', GS1_CAD: 'A1' };
const resposta = (status, corpo) => ({ status, ok: status < 300, json: async () => corpo });

test('o corpo do cadastro tem tudo o que a área pediu', () => {
  const c = montarProdutoGs1({ descricao: '  LATA   RELOGIO  ', sku: ' 4000082 ', agora: new Date('2026-12-17T10:00:00Z'), cad: 'A1' });
  assert.equal(c.gtinStatusCode, 'INACTIVE');
  assert.equal(c.gs1TradeItemIdentificationKey.gs1TradeItemIdentificationKeyCode, 'GTIN_13');
  assert.equal(c.tradeItemDescriptionInformationLang[0].tradeItemDescription, 'LATA RELOGIO');
  assert.equal(c.brandNameInformationLang[0].brandName, 'BISCOITÊ');
  assert.equal(c.additionalTradeItemIdentifications[0].additionalTradeItemIdentificationValue, '4000082');
  assert.equal(c.inDevelopmentWithoutFeaturedImage, true);
  assert.equal(c.inDevelopmentWithoutGrossWeight, true);
  assert.equal(c.deliveryPurchasingInformation.startAvailabilityDateTime, '2026-12-17T10:00:00.000Z');
  const cls = c.tradeItemClassification;
  assert.equal(cls.gpcCategoryCode, '10000160');
  assert.deepEqual(cls.additionalTradeItemClassifications.map((x) => x.additionalTradeItemClassificationCodeValue), ['1905.90.20', '17.052.00']);
});
test('sem descrição ou sem código não monta', () => {
  assert.throws(() => montarProdutoGs1({ descricao: ' ', sku: '1' }), ErroGs1);
  assert.throws(() => montarProdutoGs1({ descricao: 'X', sku: '' }), ErroGs1);
});
test('criarGtin13: login, criação e leitura do número', async () => {
  Object.assign(process.env, env); _limparTokenGs1();
  const chamadas = [];
  const f = async (url, o) => {
    chamadas.push([url, o.method]);
    if (url.endsWith('/oauth/access-token')) return resposta(201, { access_token: 'tok', expires_in: 10800 });
    return resposta(200, { result: 'SUCCESS', product: { gtinStatusCode: 'INACTIVE', gs1TradeItemIdentificationKey: { gtin: '7908739100011' } }, validations: [{ message: 'falta imagem' }] });
  };
  const r = await criarGtin13({ descricao: 'X', sku: '1' }, { f });
  assert.deepEqual(r, { gtin: '7908739100011', status: 'INACTIVE', avisos: ['falta imagem'] });
  assert.ok(chamadas[0][0].startsWith('https://api-hml.gs1br.org'), 'sem GS1_AMBIENTE=producao usa a homologação');
});
test('criarGtin13: recusa 4xx é erro certo; 5xx e falta de resposta são incertos', async () => {
  Object.assign(process.env, env); _limparTokenGs1();
  const mk = (st) => async (url) => (url.endsWith('/oauth/access-token') ? resposta(201, { access_token: 't', expires_in: 10800 }) : resposta(st, { message: 'ruim' }));
  await assert.rejects(criarGtin13({ descricao: 'X', sku: '1' }, { f: mk(422) }), (e) => e.incerto === false && /422/.test(e.message));
  await assert.rejects(criarGtin13({ descricao: 'X', sku: '1' }, { f: mk(503) }), (e) => e.incerto === true);
  const cai = async (url) => { if (url.endsWith('/oauth/access-token')) return resposta(201, { access_token: 't', expires_in: 10800 }); throw Object.assign(new Error('rede'), { name: 'TypeError' }); };
  await assert.rejects(criarGtin13({ descricao: 'X', sku: '1' }, { f: cai }), (e) => e.incerto === true);
});

import { montarAtualizacaoGs1 } from './gs1.js';
test('atualização para ativar: medidas, imagem e status', () => {
  const c = montarAtualizacaoGs1({ descricao: 'X', sku: '1', medidas: { pesoBrutoKg: 0.3, conteudoLiquidoKg: 0.25, alturaCm: 10, larguraCm: 8 }, imagem: 'https://a/b.jpg', ativar: true });
  assert.equal(c.company, undefined); assert.equal(c.gtinStatusCode, 'ACTIVE');
  assert.deepEqual(c.tradeItemWeight.grossWeight, { measurementUnitCode: 'KGM', value: 0.3 });
  assert.deepEqual(c.tradeItemMeasurements.height, { measurementUnitCode: 'CMT', value: 10 });
  assert.equal(c.inDevelopmentWithoutFeaturedImage, false); assert.equal(c.inDevelopmentWithoutGrossWeight, false);
  assert.equal(c.referencedFileInformations[0].referencedFileTypeCode, 'PRODUCT_IMAGE');
  const sem = montarAtualizacaoGs1({ descricao: 'X', sku: '1', medidas: {} });
  assert.equal(sem.gtinStatusCode, 'INACTIVE'); assert.equal(sem.inDevelopmentWithoutFeaturedImage, true); assert.equal(sem.inDevelopmentWithoutGrossWeight, true);
});
