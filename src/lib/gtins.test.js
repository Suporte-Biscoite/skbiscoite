import test from 'node:test';
import assert from 'node:assert/strict';
import { lerLinhasDeGtin } from './gtins.js';

test('lê códigos com e sem nome, em vários formatos', () => {
  const r = lerLinhasDeGtin('8000109\n4000012; BISCOITO CASTANHA\n3003028\tDEG LIMOTTONE\n2000071 LATA  RELOGIO\n\n');
  assert.deepEqual(r.map((x) => [x.codigo, x.nome]), [['8000109', ''], ['4000012', 'BISCOITO CASTANHA'], ['3003028', 'DEG LIMOTTONE'], ['2000071', 'LATA RELOGIO']]);
});
test('aponta repetido, inválido e excesso de linhas', () => {
  const r = lerLinhasDeGtin('8000109\n8000109\n;sem codigo\n$$$');
  assert.equal(r[1].erro, 'Código repetido na lista.');
  assert.ok(r[2].erro && r[3].erro);
  const muitas = lerLinhasDeGtin(Array.from({ length: 52 }, (_, i) => `1000${i + 100}`).join('\n'));
  assert.equal(muitas.filter((x) => x.erro).length, 2);
});

import { corpoDeEan, gramasParaKg, pendenciasDeAtivacao } from './gtins.js';
test('o que falta para ativar', () => {
  assert.deepEqual(pendenciasDeAtivacao({}), ['imagem', 'pesoBruto', 'conteudoLiquido', 'altura', 'largura']);
  const completo = { referencedFileInformations: [{ uniformResourceIdentifier: 'https://x/a.jpg', featuredFile: true }], tradeItemWeight: { grossWeight: { value: 0.3 } }, tradeItemMeasurements: { netContent: { value: 0.25 }, height: { value: 10 }, width: { value: 8 } } };
  assert.deepEqual(pendenciasDeAtivacao(completo), []);
  assert.deepEqual(pendenciasDeAtivacao({ ...completo, tradeItemMeasurements: { netContent: { value: 0.25 }, height: { value: 10 } } }), ['largura']);
});
test('gramas viram quilos e o corpo do EAN só troca o ean', () => {
  assert.equal(gramasParaKg('300'), 0.3); assert.equal(gramasParaKg('1,5'), 0.002); assert.equal(gramasParaKg(''), 0);
  assert.deepEqual(corpoDeEan({ codigo_produto: 1, codigo: 'A', descricao: 'X', ncm: '1', peso_bruto: 5, ean: '' }, '7908739100011'), { codigo_produto: 1, codigo: 'A', descricao: 'X', ncm: '1', ean: '7908739100011' });
});
