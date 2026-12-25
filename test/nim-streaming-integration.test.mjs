import test from 'node:test';
import assert from 'node:assert/strict';
import { completion, runTask } from '../src/agent.mjs';

const params = {
  baseUrl: 'https://nim.example.invalid/v1',
  apiKey: 'test-token-not-real',
  model: 'mock-nim-model',
  messages: [],
  stream: true,
};
const sse = value => `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`;
const frame = (delta, finish_reason = null, extra = {}) => ({
  choices: [{ index: 0, delta, finish_reason }],
  ...extra,
});
const done = sse('[DONE]');
const eventResponse = wire => new Response(wire, {
  headers: { 'content-type': 'text/event-stream; charset=utf-8' },
});
const toolPart = (index, { id = `call-${index}`, type = 'function', name = 'write_file', args = '{"path":"x"}' } = {}) => ({
  index, id, type, function: { name, arguments: args },
});

// Mirrors a serialized provider chunk shape; it is a synthetic fixture, not captured traffic.
const nimLikeNullChunk = {
  id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: 1,
  model: 'mock-nim-model', choices: [{ index: 0, delta: { role: null, content: null, tool_calls: null }, finish_reason: null }],
  usage: null,
};

async function runWithWire(wire, { execute = () => {}, onText = () => {} } = {}) {
  let requests = 0;
  const tools = { definitions: [], execute };
  const result = await runTask({
    prompt: 'mock task', tools, onText,
    request: messages => completion({
      ...params, messages,
      fetchImpl: async () => { requests++; return eventResponse(wire); },
    }),
  });
  return { result, requests };
}

test('NIM-like null role/content/tool_calls/usage are absent fields', async () => {
  const wire = sse(nimLikeNullChunk)
    + sse(frame({ role: 'assistant', content: 'OK' }, 'stop', { usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } }))
    + done;
  const { result, requests } = await runWithWire(wire);
  assert.equal(requests, 1);
  assert.equal(result.text, 'OK');
  assert.equal(result.usage.total_tokens, 3);
});

test('role assistant may repeat before finish; null fields after finish are ignored', async () => {
  const wire = sse(frame({ role: 'assistant', content: 'a' }))
    + sse(frame({ role: 'assistant', content: 'b' }, 'stop'))
    + sse(frame({ role: null, content: null, tool_calls: null }))
    + done;
  const { result } = await runWithWire(wire);
  assert.equal(result.text, 'ab');
});

test('tool null fragments are absent and non-null fragments still concatenate', async () => {
  const wire = sse(frame({ role: 'assistant', tool_calls: [{ index: 0, id: null, type: null, function: null }] }))
    + sse(frame({ tool_calls: [{ index: 0, id: 'call-', type: 'function', function: { name: 'write_', arguments: '{"path":' } }] }))
    + sse(frame({ tool_calls: [{ index: 0, function: { name: 'file', arguments: '"x"}' } }] }, 'tool_calls'))
    + done;
  let executed = 0;
  const tools = { definitions: [], execute(name, args) { executed++; assert.equal(name, 'write_file'); assert.deepEqual(args, { path: 'x' }); return { ok: true }; } };
  let requests = 0;
  const result = await runTask({ prompt: 'mock', tools, onText() {}, request: messages => completion({ ...params, messages, fetchImpl: async () => {
    requests++;
    return eventResponse(requests === 1 ? wire : sse(frame({ role: 'assistant', content: 'done' }, 'stop')) + done);
  } }) });
  assert.equal(executed, 1);
  assert.equal(requests, 2);
  assert.equal(result.modelText, 'done');
});

test('tool function array is invalid and never executes', async () => {
  const wire = sse(frame({ role: 'assistant', tool_calls: [{ index: 0, id: 'c', type: 'function', function: [] }] }, 'tool_calls')) + done;
  let executed = 0;
  await assert.rejects(runWithWire(wire, { execute() { executed++; } }));
  assert.equal(executed, 0);
});

test('no tool executes before DONE; exactly one validated execution follows DONE and final round', async () => {
  let release, executionCount = 0, requests = 0;
  const firstResponse = new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(sse(frame({ role: 'assistant', tool_calls: [toolPart(0)] }, 'tool_calls'))));
      release = () => { controller.enqueue(new TextEncoder().encode(done)); controller.close(); };
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
  const task = runTask({ prompt: 'mock', tools: { definitions: [], execute() { executionCount++; return { ok: true }; } }, onText() {}, request: messages => completion({
    ...params, messages, fetchImpl: async () => { requests++; return requests === 1 ? firstResponse : eventResponse(sse(frame({ role: 'assistant', content: 'final' }, 'stop')) + done); },
  }) });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(executionCount, 0);
  release();
  const result = await task;
  assert.equal(executionCount, 1);
  assert.equal(requests, 2);
  assert.equal(result.modelText, 'final');
});

for (const [label, wire] of [
  ['provider error', sse({ error: { message: 'synthetic provider error' } }) + done],
  ['SSE error after completed tool', sse(frame({ role: 'assistant', tool_calls: [toolPart(0)] }, 'tool_calls')) + 'event: error\ndata: {"choices":[]}\n\n' + done],
  ['truncated stream', sse(frame({ role: 'assistant', tool_calls: [toolPart(0)] }, 'tool_calls'))],
  ['bad finish', sse(frame({ role: 'assistant', content: 'x' }, 'length')) + done],
  ['tool_calls finish without a tool', sse(frame({ role: 'assistant', content: 'x' }, 'tool_calls')) + done],
  ['stop finish with a tool', sse(frame({ role: 'assistant', tool_calls: [toolPart(0)] }, 'stop')) + done],
  ['second tool invalid', sse(frame({ role: 'assistant', tool_calls: [toolPart(0), { ...toolPart(1), function: [] }] }, 'tool_calls')) + done],
  ['missing assistant role', sse(frame({ content: 'x' }, 'stop')) + done],
  ['semantic delta after finish', sse(frame({ role: 'assistant', content: 'x' }, 'stop')) + sse(frame({ content: 'late' })) + done],
  ['DONE lacks event delimiter', sse(frame({ role: 'assistant', tool_calls: [toolPart(0)] }, 'tool_calls')) + 'data: [DONE]'],
]) {
  test(`rejeita ${label} sem execução e sem retry`, async () => {
    let requests = 0, executed = 0;
    await assert.rejects(runTask({ prompt: 'mock', tools: { definitions: [], execute() { executed++; } }, onText() {}, request: messages => completion({
      ...params, messages, fetchImpl: async () => { requests++; return eventResponse(wire); },
    }) }));
    assert.equal(executed, 0);
    assert.equal(requests, 1);
  });
}

test('reasoning_content isolado não é conteúdo nem ferramenta', async () => {
  const wire = sse(frame({ role: 'assistant', reasoning_content: 'private reasoning only' }, 'stop')) + done;
  const previews = [];
  const result = await completion({ ...params, onContent: value => previews.push(value), fetchImpl: async () => eventResponse(wire) });
  assert.equal(result.message.content, null);
  assert.deepEqual(result.message.tool_calls, undefined);
  assert.deepEqual(previews, []);
});
