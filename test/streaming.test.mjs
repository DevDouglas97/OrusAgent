import test from 'node:test';
import assert from 'node:assert/strict';
import { readChatStream } from '../src/streaming.mjs';

function responseFrom(chunks, { hangAfter = false } = {}) {
  let controller;
  const body = new ReadableStream({
    start(c) { controller = c; for (const chunk of chunks) c.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk); if (!hangAfter) c.close(); },
    cancel() {}
  });
  return { response: new Response(body), controller };
}
const sse = data => `data: ${JSON.stringify(data)}\n\n`;
const base = (delta, finish = null) => ({ choices: [{ index: 0, delta, finish_reason: finish }] });

test('parses split UTF-8 and mixed SSE delimiters; returns usage and raw preview fragments', async () => {
  const wire = ': ping\r\ndata: {"choices":[{"index":0,"delta":{"role":"assistant","content":"olá 🌍"},"finish_reason":null}]}\r\r' +
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\r\n\r\ndata: [DONE]\r\n\r\n';
  const bytes = new TextEncoder().encode(wire);
  const chunks = []; for (let i=0;i<bytes.length;i+=3) chunks.push(bytes.slice(i,i+3));
  const previews = [];
  const { response } = responseFrom(chunks);
  const { message } = await readChatStream(response, { onContent: x => previews.push(x) });
  assert.equal(message.role, 'assistant');
  assert.equal(message.content, 'olá 🌍');
  assert.equal(previews.join(''), 'olá 🌍');
});

test('assembles indexed tool-call fragments and validates JSON arguments', async () => {
  const chunks = [
    sse(base({ role: 'assistant', tool_calls: [{ index: 1, id: 'call_', function: { name: 'lookup', arguments: '{"x"' } }] })),
    sse(base({ tool_calls: [{ index: 1, id: '1', function: { name: '_city', arguments: ':"A"}' } }] }, 'tool_calls')),
    'data: [DONE]\n\n'
  ];
  const { response } = responseFrom(chunks);
  const { message } = await readChatStream(response);
  assert.deepEqual(message.tool_calls, [{ id: 'call_1', type: 'function', function: { name: 'lookup_city', arguments: '{"x":"A"}' } }]);
});

test('accepts usage-only frames and multiline data events', async () => {
  const { response } = responseFrom([
    'data: {"choices":[],\n',
    'data: "usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}\n\n',
    sse(base({ role: 'assistant', content: 'ok' }, 'stop')), 'data: [DONE]\n\n'
  ]);
  const result = await readChatStream(response);
  assert.deepEqual(result.usage, { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 });
  assert.equal(result.message.content, 'ok');
});

test('rejects truncation, malformed JSON, provider errors, bad finish and invalid tool arguments', async () => {
  const cases = [
    [sse(base({ role: 'assistant', content: 'x' }, 'stop'))],
    ['data: {bad}\n\n'],
    [sse({ error: { message: 'private' } })],
    [sse(base({ role: 'assistant' }, 'length')), 'data: [DONE]\n\n'],
    [sse(base({ role: 'assistant', tool_calls: [{ index: 0, id: 'c', function: { name: 'f', arguments: '{' } }] }, 'tool_calls')), 'data: [DONE]\n\n']
  ];
  for (const chunks of cases) {
    const { response } = responseFrom(chunks);
    await assert.rejects(readChatStream(response), error => !/private|bad/.test(error.message));
  }
});

test('rejects invalid choice index and more than sixteen tool indexes', async () => {
  const { response } = responseFrom(['data: {"choices":[{"index":2,"delta":{}}]}\n\n']);
  await assert.rejects(readChatStream(response));
  const calls = Array.from({ length: 17 }, (_, index) => ({ index, id: `i${index}`, function: { name: 'x', arguments: '{}' } }));
  const r = responseFrom([sse(base({ role: 'assistant', tool_calls: calls }, 'tool_calls')), 'data: [DONE]\n\n']);
  await assert.rejects(readChatStream(r.response));
});

test('returns immediately on DONE without waiting for stream EOF', async () => {
  let controller;
  const response = new Response(new ReadableStream({ start(c) { controller = c; c.enqueue(new TextEncoder().encode(sse(base({ role: 'assistant', content: 'x' }, 'stop')) + 'data: [DONE]\n\n')); } }));
  const result = await Promise.race([readChatStream(response), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 100))]);
  assert.equal(result.message.content, 'x');
  // O leitor cancela a conexão assim que recebe DONE.
});

test('abort cancels a pending reader', async () => {
  let cancelled = false;
  const response = new Response(new ReadableStream({ cancel() { cancelled = true; } }));
  const abort = new AbortController();
  const pending = readChatStream(response, { signal: abort.signal });
  abort.abort();
  await assert.rejects(pending, /aborted/);
  assert.equal(cancelled, true);
});

test('exige delimitador do evento DONE e rejeita dados após finish', async () => {
  for (const wire of [
    sse(base({ role: 'assistant', content: 'x' }, 'stop')) + 'data: [DONE]',
    sse(base({ role: 'assistant', content: 'x' }, 'stop')) + sse(base({ content: 'y' })) + 'data: [DONE]\n\n',
  ]) await assert.rejects(readChatStream(responseFrom([wire]).response));
});

test('UTF-8 malformado e limite de 2 MiB falham e cancelam leitura', async () => {
  for (const chunk of [new Uint8Array([0xff]), new Uint8Array(2 * 1024 * 1024 + 1)]) {
    let cancelled = false;
    const response = new Response(new ReadableStream({ start(c) { c.enqueue(chunk); }, cancel() { cancelled = true; } }));
    await assert.rejects(readChatStream(response)); assert.ok(cancelled);
  }
});

test('DONE fecha conexão aberta e libera o reader', async () => {
  let cancelled = false;
  const response = new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse(base({ role: 'assistant', content: 'ok' }, 'stop')) + 'data: [DONE]\n\n')); }, cancel() { cancelled = true; } }));
  await readChatStream(response); assert.ok(cancelled); assert.equal(response.body.locked, false);
});

test('argumentos não objeto, IDs duplicados e tipo de chamada inválido são rejeitados', async () => {
  const tool = (index, id, arguments_) => ({ index, id, type: 'function', function: { name: 'f', arguments: arguments_ } });
  for (const calls of [[tool(0, 'a', 'null')], [tool(0, 'a', '[]')], [tool(0, 'a', '{}'), tool(1, 'a', '{}')], [{ ...tool(0, 'a', '{}'), type: 'other' }]]) {
    const wire = sse(base({ role: 'assistant', tool_calls: calls }, 'tool_calls')) + 'data: [DONE]\n\n';
    await assert.rejects(readChatStream(responseFrom([wire]).response));
  }
});

test('aceita CR isolado terminando DONE no EOF', async () => {
  const wire = (sse(base({ role: 'assistant', content: 'CR' }, 'stop')) + 'data: [DONE]\n\n').replace(/\n/g, '\r');
  const { message } = await readChatStream(responseFrom([wire]).response); assert.equal(message.content, 'CR');
});

test('falha de rede não propaga mensagem bruta e libera o reader', async () => {
  const response = new Response(new ReadableStream({ start(c) { c.error(new Error('raw-sensitive-network-value')); } }));
  await assert.rejects(readChatStream(response), e => !e.message.includes('raw-sensitive-network-value'));
  assert.equal(response.body.locked, false);
});
