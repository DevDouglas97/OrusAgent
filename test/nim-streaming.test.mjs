import test from 'node:test';
import assert from 'node:assert/strict';
import { readChatStream } from '../src/streaming.mjs';

// Fixtures sintéticas do contrato público OpenAI/NIM-vLLM; não são capturas da API.
const done = 'data: [DONE]\n\n';
const frame = (delta, finish_reason = null, extra = {}) => `data: ${JSON.stringify({
  id: 'chatcmpl-local', object: 'chat.completion.chunk', created: 1,
  model: 'nvidia/nemotron-3-ultra-550b-a55b', system_fingerprint: null,
  choices: [{ index: 0, delta, logprobs: null, finish_reason }], usage: null, ...extra
})}\n\n`;
const nullable = (delta = {}) => ({ role: null, content: null, tool_calls: null, ...delta });
const tool = (args = '{}') => ({ index: 0, id: 'local-call', type: 'function', function: { name: 'read_file', arguments: args } });
function response(wire, chunkSize) {
  const bytes = typeof wire === 'string' ? new TextEncoder().encode(wire) : wire;
  return new Response(new ReadableStream({ start(c) {
    for (let i = 0; i < bytes.length; i += chunkSize ?? bytes.length) c.enqueue(bytes.slice(i, i + (chunkSize ?? bytes.length)));
    c.close();
  } }));
}
const validText = frame(nullable({ role: 'assistant' })) + frame(nullable({ content: 'Olá 🌍' })) +
  frame(nullable(), 'stop') + 'data: {"choices":[],"usage":{"prompt_tokens":2,"completion_tokens":3,"total_tokens":5}}\n\n' + done;

test('campos opcionais null e role assistant redundante são atualizações parciais neutras', async () => {
  const wire = frame(nullable({ role: 'assistant' })) + frame(nullable({ role: 'assistant', content: 'ok' })) + frame(nullable(), 'stop') + frame(nullable()) + done;
  const result = await readChatStream(response(wire));
  assert.deepEqual(result.message, { role: 'assistant', content: 'ok' });
});

for (const [label, wire] of [
  ['LF', validText], ['CRLF', validText.replace(/\n/g, '\r\n')], ['CR', validText.replace(/\n/g, '\r')],
  ['BOM/comentários/campos SSE', '\uFEFF: heartbeat\nid: local\nretry: 1000\nevent: message\n' + validText],
]) test(`NIM-like ${label}: aceita cada possível ponto de divisão em dois chunks`, async () => {
  const bytes = new TextEncoder().encode(wire);
  for (let split = 1; split < bytes.length; split++) {
    const result = await readChatStream(new Response(new ReadableStream({ start(c) {
      c.enqueue(bytes.slice(0, split)); c.enqueue(bytes.slice(split)); c.close();
    } })));
    assert.equal(result.message.content, 'Olá 🌍', `split ${split}`);
    assert.equal(result.usage.total_tokens, 5);
  }
  assert.equal((await readChatStream(response(wire, 1))).message.content, 'Olá 🌍');
});

test('remonta chamadas com campos null e argumentos UTF-8 intercalados por índice', async () => {
  const wire = frame(nullable({ role: 'assistant', tool_calls: [
    { index: 1, id: 'b', type: 'function', function: { name: 'second', arguments: '{"city":' } },
    { index: 0, id: 'a', type: 'function', function: { name: 'read_file', arguments: null } }
  ] })) + frame(nullable({ tool_calls: [
    { index: 0, id: null, type: null, function: null },
    { index: 1, id: null, type: null, function: { name: null, arguments: '"São Paulo"}' } },
    { index: 0, id: null, type: null, function: { name: null, arguments: '{"path":"known.txt"}' } }
  ] }), 'tool_calls') + done;
  const { message } = await readChatStream(response(wire, 1));
  assert.deepEqual(message.tool_calls.map(c => c.id), ['a', 'b']);
  assert.deepEqual(JSON.parse(message.tool_calls[0].function.arguments), { path: 'known.txt' });
  assert.deepEqual(JSON.parse(message.tool_calls[1].function.arguments), { city: 'São Paulo' });
});

test('event:error nunca vira sucesso, mesmo se data parecer choices vazio ou DONE', async () => {
  for (const payload of ['{"choices":[]}', '[DONE]', '{"message":"private-provider-body"}', '']) {
    const wire = frame(nullable({ role: 'assistant', tool_calls: [tool()] }), 'tool_calls') + `event: error\ndata: ${payload}\n\n` + done;
    await assert.rejects(readChatStream(response(wire, 1)), error => error.code === 'ORUS_STREAM' && !error.message.includes('private-provider-body'));
  }
});

test('campo event é reiniciado no próximo evento e último valor prevalece conforme SSE', async () => {
  const wire = 'event: error\n\nevent: error\nevent: message\n' + validText;
  assert.equal((await readChatStream(response(wire, 1))).message.content, 'Olá 🌍');
});

test('NIM-like incompleto é rejeitado em cada truncamento de bytes antes do DONE delimitado', async () => {
  const bytes = new TextEncoder().encode(frame(nullable({ role: 'assistant', tool_calls: [tool('{"path":"known.txt"}')] }), 'tool_calls') + done);
  for (let end = 0; end < bytes.length; end++) {
    await assert.rejects(readChatStream(response(bytes.slice(0, end), 7)), `end ${end}`);
  }
});

const invalidDeltas = [
  { role: 'user' }, { role: 0 }, { content: [] }, { tool_calls: {} },
  { tool_calls: [null] }, { tool_calls: [{ ...tool(), index: null }] },
  { tool_calls: [{ ...tool(), id: 1 }] }, { tool_calls: [{ ...tool(), type: 'other' }] },
  { tool_calls: [{ ...tool(), function: [] }] }, { tool_calls: [{ ...tool(), function: 'read_file' }] },
  { tool_calls: [{ ...tool(), function: { name: 1 } }] },
  { tool_calls: [{ ...tool(), function: { arguments: {} } }] }
];
test('aceitar null não aceita tipos malformados ou troca de role', async () => {
  for (const delta of invalidDeltas) {
    await assert.rejects(readChatStream(response(frame(nullable({ role: 'assistant' })) + frame(nullable(delta)) + frame(nullable(), 'stop') + done, 3)));
  }
});

test('dados semânticos após finish continuam rejeitados; role assistant continua obrigatório', async () => {
  for (const delta of [{ role: 'assistant' }, { content: 'extra' }, { tool_calls: [tool()] }, { reasoning_content: 'extra' }]) {
    await assert.rejects(readChatStream(response(frame(nullable({ role: 'assistant' }), 'stop') + frame(nullable(delta)) + done)));
  }
  await assert.rejects(readChatStream(response(frame(nullable({ content: 'sem role' }), 'stop') + done)));
});

test('não inventa id, nome ou argumentos quando metadados são apenas null', async () => {
  for (const part of [
    { index: 0, id: null, type: null, function: null },
    { ...tool(), id: null },
    { ...tool(), function: { name: null, arguments: '{}' } },
    { ...tool(), function: { name: 'read_file', arguments: null } },
  ]) await assert.rejects(readChatStream(response(frame(nullable({ role: 'assistant', tool_calls: [part] }), 'tool_calls') + done)));
});

test('reasoning é ignorado: só content integra prévia e mensagem pública', async () => {
  const previews = [];
  const wire = frame(nullable({ role: 'assistant', reasoning_content: 'private-thought' })) + frame(nullable({ reasoning: 'private-thought' })) + frame(nullable({ content: 'Resposta' }), 'stop') + done;
  const result = await readChatStream(response(wire, 2), { onContent: c => previews.push(c) });
  assert.equal(result.message.content, 'Resposta');
  assert.equal(previews.join(''), 'Resposta');
  assert.ok(!JSON.stringify(result).includes('private-thought'));
});
