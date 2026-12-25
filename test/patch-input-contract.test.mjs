import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTools, definitions } from '../src/tools.mjs';
import { completion, runTask } from '../src/agent.mjs';
import { createRuntime } from '../src/runtime.mjs';

const base = { baseUrl: 'https://example.invalid/v1', apiKey: 'mock-only', model: 'mock', messages: [] };
const patchText = '*** Begin Patch\n*** Add File: fresh.txt\n+value\n*** End Patch\n';
const data = value => `data: ${JSON.stringify(value)}\n\n`;
const event = (delta, finish = null) => data({ choices: [{ index: 0, delta, finish_reason: finish }] });
const done = 'data: [DONE]\n\n';
const sseCall = args => event({ role: 'assistant', tool_calls: [{ index: 0, id: 'preview-id', type: 'function', function: { name: 'preview_patch', arguments: JSON.stringify(args) } }] }, 'tool_calls') + done;
const sseRawCall = raw => event({ role: 'assistant', tool_calls: [{ index: 0, id: 'preview-id', type: 'function', function: { name: 'preview_patch', arguments: raw } }] }, 'tool_calls') + done;
const response = wire => new Response(wire, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });

function previewDefinition() { return definitions.find(item => item.function.name === 'preview_patch').function.parameters; }

test('schema preview_patch é oneOf textual estrito, com alias apenas string', () => {
  const schema = previewDefinition();
  assert.equal(schema.type, 'object');
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.oneOf.map(option => option.required), [['patch'], ['patch_bytes']]);
  assert.deepEqual(schema.required, []);
  assert.deepEqual(Object.keys(schema.properties).sort(), ['patch', 'patch_bytes']);
  assert.equal(schema.properties.patch.type, 'string');
  assert.equal(schema.properties.patch.minLength, 1);
  assert.equal(schema.properties.patch_bytes.type, 'string');
  assert.equal(schema.properties.patch_bytes.minLength, 1);
  for (const option of schema.oneOf) assert.deepEqual(Object.keys(option), ['required']);
});

for (const raw of [
  `{"patch":${JSON.stringify(patchText)},"patch":${JSON.stringify(patchText)}}`,
  `{"patch_bytes":${JSON.stringify(patchText)},"patch_bytes":${JSON.stringify(patchText)}}`,
  `{"patch":${JSON.stringify(patchText)},"\\u0070atch":${JSON.stringify(patchText)}}`,
]) test('SSE rejeita chave JSON de topo duplicada, inclusive escapes, sem executar a rodada', async () => {
  let executed = 0;
  const tools = { definitions, async execute() { executed++; } };
  await assert.rejects(runTask({ prompt: 'mock', tools, onText() {}, request: messages => completion({ ...base, messages, stream: true, fetchImpl: async () => response(sseRawCall(raw)) }) }), /duplicad/i);
  assert.equal(executed, 0);
});

test('auditoria de preview_patch não retém corpo, somente metadados de entrada', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-patch-audit-'));
  try {
    const runtime = await createRuntime({ root });
    const tools = await createTools({ root, audit: runtime.log });
    for (const field of ['patch', 'patch_bytes']) await tools.execute('preview_patch', { [field]: patchText });
    await assert.rejects(tools.execute('preview_patch', { patch: patchText, patch_bytes: patchText }));
    await assert.rejects(tools.execute('preview_patch', { patch_bytes: patchText, surprise: 'UNKNOWN_BODY_SENTINEL' }));
    const recorded = await fs.readFile(path.join(root, '.orus/logs/acoes.jsonl'), 'utf8');
    assert.ok(!recorded.includes('*** Begin Patch'));
    assert.ok(!recorded.includes('UNKNOWN_BODY_SENTINEL'));
    assert.ok(!recorded.includes('+value'));
    const events = recorded.trim().split('\n').map(JSON.parse);
    assert.deepEqual(events.map(e => e.args.input_field), ['patch', 'patch_bytes', 'both', 'patch_bytes']);
    for (const event of events) {
      assert.equal(typeof event.args.patch_bytes, 'number');
      assert.deepEqual(Object.keys(event.args).sort(), ['input_field', 'input_type', 'patch_bytes']);
      assert.ok(!Object.hasOwn(event.result, 'diff'));
    }
    assert.equal(events[0].args.patch_bytes, Buffer.byteLength(patchText));
    assert.equal(events[1].args.patch_bytes, Buffer.byteLength(patchText));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

for (const field of ['patch', 'patch_bytes']) {
  test(`SSE Node22 chama preview_patch usando campo ${field}`, async () => {
    const args = { [field]: patchText };
    let calls = 0, executed = 0;
    const tools = { definitions, async execute(name, received) { executed++; assert.equal(name, 'preview_patch'); assert.deepEqual(received, args); return { preview_id: 'p' }; } };
    const result = await runTask({ prompt: 'mock', tools, onText() {}, request: messages => completion({ ...base, messages, stream: true, fetchImpl: async () => { calls++; return response(calls === 1 ? sseCall(args) : event({ role: 'assistant', content: 'ok' }, 'stop') + done); } }) });
    assert.equal(result.modelText, 'ok'); assert.equal(calls, 2); assert.equal(executed, 1);
  });
}

const invalidInputs = [
  ['ausente', {}],
  ['empty', { patch: '' }],
  ['nonstring', { patch: 42 }],
  ...['patch', 'patch_bytes'].flatMap(field => [null, false, [], {}, ['text']].map((value, i) => [`${field} não string ${i}`, { [field]: value }])),
  ['somente desconhecido', { surprise: patchText }],
  ['alias com desconhecido', { patch_bytes: patchText, surprise: true }],
  ['alias whitespace', { patch_bytes: '   ' }],
  ['sem objeto', null],
  ['array de argumentos', []],
  ['base64 não textual', { patch_bytes: 'KioqIEJFR0lOIFBBVENIKioq' }],
  ['ambos', { patch: patchText, patch_bytes: patchText }],
  ['campo desconhecido', { patch: patchText, surprise: true }],
  ['alias numérico', { patch_bytes: 42 }],
  ['patch vazio via alias', { patch_bytes: '' }],
  ['malformed patch', { patch: 'not a patch' }],
  ['patch malformado via alias', { patch_bytes: 'not a patch' }],
  ['targets duplicados', { patch: '*** Begin Patch\n*** Add File: dup.txt\n+one\n*** Add File: dup.txt\n+two\n*** End Patch\n' }],
];
for (const [label, args] of invalidInputs) {
  test(`SSE recusa ${label} sem arquivos, backups, histórico ou aprovação`, async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-patch-contract-'));
    try {
      await fs.mkdir(path.join(root, '.orus', 'backups'), { recursive: true });
      let approvals = 0, executed = 0;
      const tools = await createTools({ root, controlApprove: async () => { approvals++; return true; }, approve: async () => { approvals++; return true; } });
      const wrapped = { definitions, async execute(name, received) { executed++; return tools.execute(name, received); } };
      let requests = 0;
      const task = runTask({ prompt: 'mock', tools: wrapped, onText() {}, request: messages => completion({ ...base, messages, stream: true, fetchImpl: async () => {
        if (++requests === 1) return response(sseCall(args));
        const result = JSON.parse(messages.at(-1).content);
        assert.equal(typeof result.error, 'string');
        assert.equal(result.preview_id, undefined);
        return response(event({ role: 'assistant', content: 'Entrada recusada.' }, 'stop') + done);
      } }) });
      if (args === null || Array.isArray(args)) await assert.rejects(task);
      else assert.equal((await task).modelText, 'Entrada recusada.');
      assert.equal(executed, args === null || Array.isArray(args) ? 0 : 1);
      assert.equal(approvals, 0);
      assert.equal(tools.historyStatus().undo, 0);
      assert.equal(tools.historyStatus().redo, 0);
      assert.deepEqual((await fs.readdir(root)).sort(), ['.orus']);
      assert.deepEqual(await fs.readdir(path.join(root, '.orus')), ['backups']);
      assert.deepEqual(await fs.readdir(path.join(root, '.orus', 'backups')), []);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
}
