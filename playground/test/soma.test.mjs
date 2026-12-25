import test from 'node:test';
import assert from 'node:assert/strict';
import { soma } from '../src/soma.mjs';

test('exemplo: soma números positivos e negativos', () => {
  assert.equal(soma(2, 3), 5);
  assert.equal(soma(-4, 1), -3);
});
