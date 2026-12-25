import test from 'node:test';
import assert from 'node:assert/strict';
import { createStreamOutput, sanitizeTerminal } from '../src/stream-output.mjs';
function collect(options = {}) { const chunks = []; return { chunks, stream: createStreamOutput({ ...options, onText: value => chunks.push(value) }) }; }

test('redige segredo reconstruído ao remover ANSI; OSC pendente e CR não chegam ao terminal', () => {
  const { chunks, stream } = collect({ secretValues: ['sensitive-value'] });
  const input = 'prefix sensitive-\x1b[31mvalue texto ' + 'normal '.repeat(40) + '\x1b]52;c;clipboard';
  for (const c of input) { stream.push(c); assert.ok(!chunks.join('').includes('sensitive-value')); }
  stream.finish();
  assert.ok(chunks.join('').includes('[REDACTED]')); assert.ok(!chunks.join('').includes('clipboard'));
  assert.equal(sanitizeTerminal('a\rb\r\nc\tend'), 'a\nb\nc    end');
});

test('segredo longo dividido por cada posição não vaza nem parcialmente', () => {
  const secret = 'LONG-SECRET-' + 'x'.repeat(180);
  for (let split = 1; split < secret.length; split++) {
    const { chunks, stream } = collect({ secretValues: [secret] });
    stream.push('normal '.repeat(40) + secret.slice(0, split));
    assert.ok(!chunks.join('').includes('LONG-SECRET-'));
    stream.push(secret.slice(split) + ' final '.repeat(40)); stream.finish();
    assert.ok(!chunks.join('').includes('LONG-SECRET-')); assert.ok(chunks.join('').includes('[REDACTED]'));
  }
});

test('limite de prévia falha fechado e não libera cauda pendente', () => {
  const { chunks, stream } = collect(); stream.push('cauda');
  assert.throws(() => stream.push('x'.repeat(2 * 1024 * 1024)), /2 MiB/); stream.finish(); assert.equal(chunks.join(''), '');
});
