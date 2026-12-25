import test from 'node:test';
import assert from 'node:assert/strict';
import { completion } from '../src/agent.mjs';
import { parseArgs } from '../src/config.mjs';

const payload = () => new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } });
const call = (fetchImpl, extra = {}) => completion({ baseUrl: 'https://example.test/v1', apiKey: 'secret', model: 'test', messages: [], tools: [], fetchImpl, timeoutMs: 1000, ...extra });

test('api-attempts validates 1..3, default one', async () => {
  assert.equal(parseArgs([]).apiAttempts, 1);
  assert.equal(parseArgs(['--api-attempts', '3']).apiAttempts, 3);
  for (const n of ['0', '4', '1.5']) assert.throws(() => parseArgs(['--api-attempts', n]), /1 a 3/);
  for (const n of [0, 4]) await assert.rejects(call(async () => payload(), { apiAttempts: n }), /1 a 3/);
});
test('default makes one request; opt-in retries 503 then succeeds', async () => {
  let n = 0; await assert.rejects(call(async () => { n++; return new Response('', { status: 503 }); })); assert.equal(n, 1);
  n = 0; const result = await call(async () => { n++; return n === 1 ? new Response('', { status: 503 }) : payload(); }, { apiAttempts: 2, retryBaseDelayMs: 0, tools: [{ type: 'function', function: { name: 'tool', parameters: { type: 'object' } } }] }); assert.equal(n, 2); assert.equal(result.message.content, 'ok');
});
test('429, 502 and 504 retry, and attempts are capped at three', async () => {
  for (const status of [429, 502, 504]) { let n = 0; const result = await call(async () => { n++; return n === 1 ? new Response('', { status }) : payload(); }, { apiAttempts: 3, retryBaseDelayMs: 0 }); assert.equal(n, 2); assert.equal(result.message.content, 'ok'); }
  let n = 0; await assert.rejects(call(async () => { n++; return new Response('', { status: 503 }); }, { apiAttempts: 3, retryBaseDelayMs: 0 })); assert.equal(n, 3);
});
test('noneligible status and fetch TypeError are not retried', async () => {
  for (const status of [400, 401, 403, 500]) { let n = 0; await assert.rejects(call(async () => { n++; return new Response('', { status }); }, { apiAttempts: 3, retryBaseDelayMs: 0 })); assert.equal(n, 1); }
  let n = 0; await assert.rejects(call(async () => { n++; throw new TypeError('secret'); }, { apiAttempts: 3, retryBaseDelayMs: 0 })); assert.equal(n, 1);
});
test('partial SSE response is not retried', async () => {
  let n = 0; const response = new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {}\n\n')); c.error(new Error('broken')); } }), { headers: { 'content-type': 'text/event-stream' } });
  await assert.rejects(call(async () => { n++; return response; }, { apiAttempts: 3, retryBaseDelayMs: 0, stream: true })); assert.equal(n, 1);
});
test('retryBaseDelayMs is validated before fetch', async () => { let n = 0; await assert.rejects(call(async () => { n++; return payload(); }, { apiAttempts: 2, retryBaseDelayMs: 6401 }), /6400/); assert.equal(n, 0); });
test('broken response body is not retried', async () => {
  let n = 0; const broken = new Response(new ReadableStream({ start(c) { c.error(new Error('broken')); } }), { headers: { 'content-type': 'application/json' } });
  await assert.rejects(call(async () => { n++; return broken; }, { apiAttempts: 3, retryBaseDelayMs: 0 })); assert.equal(n, 1);
});
test('checkStop is polled during retry backoff', async () => {
  let n = 0, checks = 0; const pending = call(async () => { n++; return new Response('', { status: 503 }); }, { apiAttempts: 3, retryBaseDelayMs: 100, stopPollMs: 10, checkStop: async () => { if (++checks >= 3) throw Object.assign(new Error('stop'), { name: 'EmergencyStop' }); } });
  await assert.rejects(pending, /stop/); assert.equal(n, 1); assert.ok(checks >= 3);
});
test('cancellation during backoff and shared total timeout stop retries', async () => {
  let n = 0; const controller = new AbortController();
  const pending = call(async () => { n++; return new Response('', { status: 503 }); }, { apiAttempts: 3, retryBaseDelayMs: 1000, signal: controller.signal });
  setTimeout(() => controller.abort(new Error('cancelled')), 20); await assert.rejects(pending); assert.equal(n, 1);
  n = 0; const started = Date.now();
  await assert.rejects(call(async () => { n++; return new Response('', { status: 503 }); }, { apiAttempts: 3, retryBaseDelayMs: 1000, timeoutMs: 35 }));
  assert.equal(n, 1); assert.ok(Date.now() - started < 400);
});
