import test from 'node:test';
import assert from 'node:assert/strict';
import { createStreamOutput, sanitizeTerminal } from '../src/stream-output.mjs';

function collect(options = {}) {
  const chunks = [];
  return { chunks, stream: createStreamOutput({ ...options, onText: value => chunks.push(value) }) };
}

test('known secrets split at every character and across newline never leak', () => {
  const secret = 'alpha\nbeta-token';
  const { chunks, stream } = collect({ secretValues: [secret] });
  const input = `before ${secret} after this is a sufficiently long sentence to release incrementally.`;
  for (const ch of input) { stream.push(ch); assert.ok(!chunks.join('').includes(secret)); }
  stream.finish();
  assert.equal(chunks.join(''), `before [REDACTED] after this is a sufficiently long sentence to release incrementally.`);
});

test('credential assignments and bearer token are redacted across character chunks', () => {
  const { chunks, stream } = collect();
  const input = 'please hide token = my-hidden-token and Bearer abc.DEF-123 trailing ordinary sentence here.';
  for (const ch of input) { stream.push(ch); assert.ok(!/my-hidden-token|Bearer abc\.DEF-123/.test(chunks.join(''))); }
  stream.finish();
  assert.equal(chunks.join(''), 'please hide token = [REDACTED] and Bearer [REDACTED] trailing ordinary sentence here.');
});

test('terminal CSI/OSC, C1 and bidi controls split across chunks do not reach callbacks', () => {
  const { chunks, stream } = collect();
  const input = `safe\x1b[31m red\x1b]0;bad title\x07 text\x9b31m C1\u202e bidi \x1b[unfinished`;
  for (const ch of input) { stream.push(ch); assert.ok(!/[\x1b\x9b\u202e]/.test(chunks.join(''))); }
  stream.finish();
  assert.equal(chunks.join(''), 'safe red text C1 bidi nfinished');
});

test('discard never flushes withheld text; finish flushes sanitized remainder', () => {
  const a = collect();
  a.stream.push('not yet released secret-ish');
  a.stream.discard();
  a.stream.finish();
  assert.equal(a.chunks.join(''), '');
  const b = collect();
  b.stream.push('short final');
  b.stream.finish();
  assert.equal(b.chunks.join(''), 'short final');
});

test('custom sanitizer prefix instability fails closed; terminal helper strips controls', () => {
  let calls = 0;
  const got = [];
  const stream = createStreamOutput({ sanitize: s => ++calls === 1 ? s : s.replace('hello', 'other'), onText: x => got.push(x) });
  stream.push('hello this is a sufficiently long sentence with enough words to exceed the safety holdback and release a prefix.');
  assert.ok(got.length > 0);
  const before = got.join('');
  assert.throws(() => stream.push('more text'), /prévia/);
  assert.equal(got.join(''), before);
  assert.equal(sanitizeTerminal('a\x1b[2Kb\u200f'), 'ab');
});
