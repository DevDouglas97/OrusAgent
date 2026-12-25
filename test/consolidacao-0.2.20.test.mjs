import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSpecification } from '../src/spec.mjs';
import { diffLineColor } from '../src/tui.mjs';

test('/especificar gera etapas e critérios de aceite sem API', () => {
  const spec = buildSpecification('corrigir o login que aceita senha vazia');
  assert.match(spec, /# Especificação — corrigir o login/);
  assert.match(spec, /Tipo provável: correção/);
  assert.match(spec, /## Critérios de aceite/);
  assert.match(spec, /node --check/);
  assert.match(spec, /Fora de escopo/);
  assert.throws(() => buildSpecification('  '), /especificar/);
  assert.match(buildSpecification('criar relatório de vendas'), /Tipo provável: funcionalidade/);
});

test('diff colorido: adição verde, remoção vermelha, plain sem cor', () => {
  assert.ok(diffLineColor('+linha nova'));
  assert.ok(diffLineColor('-linha velha'));
  assert.notEqual(diffLineColor('+x'), diffLineColor('-x'));
  assert.equal(diffLineColor('+++ b/arquivo'), null);
  assert.equal(diffLineColor('--- a/arquivo'), null);
  assert.equal(diffLineColor('+x', true), null);
  assert.equal(diffLineColor('texto comum'), null);
});
