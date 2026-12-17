import test from 'node:test';
import assert from 'node:assert/strict';
import { celulasParaPreencher, escolherLinha, producaoDoCodigo } from './planilha.js';

test('só 300 e 400 entram, com a produção certa', () => {
  assert.equal(producaoDoCodigo('4000078'), 'INTERNA'); assert.equal(producaoDoCodigo('3003028'), 'EXTERNA');
  assert.equal(producaoDoCodigo('7000001'), null); assert.equal(producaoDoCodigo('2000071'), null);
});
const grade = [['', '4000077', '\tFIBRALATA TRIPLO CHOCOLATE'], ['', '4000078', 'DECORADO MUNDO'], ['', '', 'QUICHE GRANDE LORRAINE ', '', 'SALGADOS', 'MARCOS', '11/12/2026', '', '', '', 'EXTERNA'], ['', '', 'SALADA BISCOITÊ', '', 'SALGADOS', 'MARCOS', '11/12/2026', '', '', '', 'INTERNA'], [], []];
test('acha a linha do próprio nome (sem código) e só preenche o que está vazio', () => {
  const item = { codigo: '4009001', nome: 'Quiche grande lorraine', solicitante: 'Marcos', data: '11/12/2026', producao: 'EXTERNA' };
  const e = escolherLinha(grade, 3, item);
  assert.equal(e.linha, 5); assert.equal(e.existente, true);
  assert.deepEqual(celulasParaPreencher(e, item), [{ celula: 'A5', valor: 'EM PROCESSO' }, { celula: 'B5', valor: '4009001' }]);
});
test('produto novo entra na primeira linha vazia depois do último dado; repetido não duplica', () => {
  const item = { codigo: '4009002', nome: 'PRODUTO NOVO', solicitante: 'Ana', data: '17/12/2026', producao: 'INTERNA' };
  const e = escolherLinha(grade, 3, item);
  assert.equal(e.linha, 7); assert.equal(celulasParaPreencher(e, item).length, 6);
  assert.equal(escolherLinha(grade, 3, item, new Set([7])).linha, 8);
  assert.equal(escolherLinha(grade, 3, { ...item, codigo: '4000078' }).jaTem, true);
});
