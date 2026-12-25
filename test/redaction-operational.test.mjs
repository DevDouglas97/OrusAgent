import test from 'node:test';
import assert from 'node:assert/strict';
import { createRedactor } from '../src/runtime.mjs';

test('operational sanitizer preserves token identifiers and JSON arguments but still removes credentials', () => {
  const redactor = createRedactor(['known-secret']);
  const source = 'const tokens = ["a"]; const token = tokens[0]; const targetToken = tokens[tokens.length - 1]; return [token, targetToken];';
  assert.match(redactor(source), /const token = \[REDACTED\]/);
  assert.equal(redactor.operational(source), source);
  const args = '{"token":"a","targetToken":"b","code":"const token = tokens[0]"}';
  assert.equal(redactor.operational(args), args);
  assert.equal(redactor.operational('known-secret Bearer abc.DEF-123'), '[REDACTED] Bearer [REDACTED]');
  assert.deepEqual({ ...redactor.operational({ token: 'ordinary', targetToken: 'ok' }) }, { token: 'ordinary', targetToken: 'ok' });
});
