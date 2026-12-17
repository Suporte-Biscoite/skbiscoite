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
