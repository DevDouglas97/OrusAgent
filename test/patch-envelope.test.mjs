import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parsePatch, applyFilePatch } from '../src/patch.mjs';
import { createTools, definitions } from '../src/tools.mjs';
import { completion, runTask, SYSTEM } from '../src/agent.mjs';
import { createRuntime } from '../src/runtime.mjs';

const add = '*** Begin Patch\n*** Add File: fresh.txt\n+value\n+\n*** End Patch';
const update = '*** Begin Patch\n*** Update File: old.txt\n@@\n-old\n+new\n*** End Patch';

for (const source of [add, update]) test('envelope com e sem LF final gera entradas idênticas, sem alterar conteúdo', () => {
  assert.deepEqual(parsePatch(source), parsePatch(source + '\n'));
  const entry = parsePatch(source)[0];
  if (entry.operation === 'add') assert.equal(applyFilePatch(entry, null), 'value\n\n');
  else {
    assert.equal(applyFilePatch(entry, 'old\n'), 'new\n');
    assert.equal(applyFilePatch(entry, 'old'), 'new');
  }
});

const malformed = [
  ['espaço antes', ' ' + add],
  ['LF antes', '\n' + add],
  ['BOM antes', '\ufeff' + add],
  ['espaço após', add + ' '],
  ['LF extra após', add + '\n\n'],
  ['tab após', add + '\t'],
  ['cercas Markdown', '```diff\n' + add + '\n```'],
  ['prosa antes', 'Segue o patch:\n' + add],
  ['prosa após', add + '\nPronto'],
  ['sem Begin', add.slice('*** Begin Patch\n'.length)],
  ['sem End', add.slice(0, -'*** End Patch'.length)],
  ['Begin sem LF', add.replace('*** Begin Patch\n', '*** Begin Patch')],
  ['End na mesma linha do corpo', add.replace('\n*** End Patch', '*** End Patch')],
  ['quebras duplamente escapadas', add.replaceAll('\n', '\\n')],
  ['CRLF', add.replaceAll('\n', '\r\n')],
  ['NUL', add + '\0'],
  ['controle', add.replace('+value', '+\x1b[31mvalue')],
  ['surrogate inválido', add.replace('+value', '+\ud800')],
  ['diretiva Delete', '*** Begin Patch\n*** Delete File: old.txt\n*** End Patch'],
  ['hunk numerado', update.replace('@@\n', '@@ -1 +1 @@\n')],
  ['hunk com cabeçalho', update.replace('@@\n', '@@ old\n')],
  ['caminho traversal', add.replace('fresh.txt', '../fresh.txt')],
  ['alvo duplicado', add.replace('*** End Patch', '*** Add File: fresh.txt\n+again\n*** End Patch')],
  ['sem alvos', '*** Begin Patch\n*** End Patch'],
];
for (const [label, value] of malformed) test(`recusa conservadora do envelope/corpo: ${label}`, () => {
  assert.throws(() => parsePatch(value));
  assert.throws(() => parsePatch(value + '\n'));
});

test('diagnóstico de envelope é acionável e não ecoa corpo nem nomes de arquivo', () => {
  const privateBody = '*** Begin Patch\n*** Add File: PRIVATE_FILENAME_SENTINEL\n+PRIVATE_BODY_SENTINEL\n*** End Patch ';
  assert.throws(() => parsePatch(privateBody), error => {
    assert.match(error.message, /Invalid patch envelope \[begin=ok; end=invalid; literal_backslash_n=false\]/);
    assert.match(error.message, /LF após End Patch é opcional/);
    assert.match(error.message, /Reenvie preview_patch/);
    assert.doesNotMatch(error.message, /PRIVATE_/);
    return true;
  });
  assert.throws(() => parsePatch(add.replaceAll('\n', '\\n')), /begin=invalid; end=invalid; literal_backslash_n=true/);
});

test('instruções e descrição incluem exemplos completos que o parser aceita', () => {
  const description = definitions.find(d => d.function.name === 'preview_patch').function.description;
  const examples = description.match(/\*\*\* Begin Patch\n[\s\S]*?\n\*\*\* End Patch/g);
  assert.equal(examples.length, 2);
  for (const example of examples) assert.equal(parsePatch(example).length, 1);
  const example = SYSTEM.match(/\*\*\* Begin Patch\n[\s\S]*?\n\*\*\* End Patch/)[0];
  assert.equal(parsePatch(example).length, 1);
  assert.match(SYSTEM, /nem contorne a prévia/);
});

for (const field of ['patch', 'patch_bytes']) for (const terminalLf of [true, false]) test(`prévia sem escrita, aprovação negada, ${field}, LF=${terminalLf}`, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-envelope-preview-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let approvals = 0;
  const tools = await createTools({ root, approvalMode: 'automatic', controlApprove: async () => { approvals++; return false; } });
  const preview = await tools.execute('preview_patch', { [field]: add + (terminalLf ? '\n' : '') });
  assert.equal(preview.changed, false);
  assert.equal(preview.truncated, false);
  assert.equal(typeof preview.preview_id, 'string');
  assert.deepEqual(await fs.readdir(root), []);
  assert.equal(approvals, 0);
  const denied = await tools.execute('apply_patch', { preview_id: preview.preview_id, path: 'fresh.txt' });
  assert.equal(denied.changed, false);
  assert.equal(denied.cancelled, true);
  assert.equal(approvals, 1);
  assert.deepEqual(await fs.readdir(root), []);
  assert.deepEqual(tools.historyStatus(), { undo: 0, redo: 0 });
});

test('recusa por envelope na auditoria não persiste corpo nem cria backup/histórico', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-envelope-audit-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let approvals = 0;
  const runtime = await createRuntime({ root });
  const tools = await createTools({ root, audit: runtime.log, controlApprove: async () => { approvals++; return true; } });
  await assert.rejects(tools.execute('preview_patch', { patch: add.replace('+value', '+PRIVATE_BODY_SENTINEL') + ' ' }), /end=invalid/);
  const audit = await fs.readFile(path.join(root, '.orus/logs/acoes.jsonl'), 'utf8');
  assert.match(audit, /end=invalid/);
  assert.doesNotMatch(audit, /PRIVATE_BODY_SENTINEL|\+value|\*\*\* Begin Patch\\n/);
  assert.equal(approvals, 0);
  assert.deepEqual(tools.historyStatus(), { undo: 0, redo: 0 });
  assert.deepEqual(await fs.readdir(root), ['.orus']);
  assert.deepEqual(await fs.readdir(path.join(root, '.orus')), ['logs']);
});

for (const field of ['patch', 'patch_bytes']) test(`SSE simulado: erro acionável, correção explícita sem LF, aprovação manual (${field})`, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-envelope-sse-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let approvals = 0, requests = 0;
  const tools = await createTools({ root, approvalMode: 'automatic', controlApprove: async () => { approvals++; return true; } });
  const frame = (message, finish) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: message, finish_reason: finish }] }) + '\n\ndata: [DONE]\n\n';
  const call = (id, name, args) => ({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
  const result = await runTask({ prompt: 'Teste offline de correção de envelope', tools, onText() {}, request: messages => completion({
    baseUrl: 'https://example.invalid/v1', apiKey: 'synthetic-not-real', model: 'nvidia/nemotron-3-ultra-550b-a55b', messages, tools: tools.definitions, stream: true,
    fetchImpl: async () => {
      requests++;
      let message, finish = 'tool_calls';
      if (requests === 1) message = call('bad', 'preview_patch', { [field]: '```diff\n' + add + '\n```' });
      else if (requests === 2) {
        const error = JSON.parse(messages.at(-1).content);
        assert.match(error.error, /Invalid patch envelope/);
        assert.equal(error.preview_id, undefined);
        assert.equal(approvals, 0);
        assert.deepEqual(await fs.readdir(root), []);
        message = call('good', 'preview_patch', { [field]: add });
      } else if (requests === 3) {
        const preview = JSON.parse(messages.at(-1).content);
        assert.equal(preview.changed, false);
        assert.equal(approvals, 0);
        assert.deepEqual(await fs.readdir(root), []);
        message = call('apply', 'apply_patch', { preview_id: preview.preview_id, path: 'fresh.txt' });
      } else {
        assert.equal(JSON.parse(messages.at(-1).content).complete, true);
        message = { role: 'assistant', content: 'Aplicado após revisão manual; API simulada.' }; finish = 'stop';
      }
      return new Response(frame(message, finish), { headers: { 'content-type': 'text/event-stream' } });
    },
  }) });
  assert.match(result.text, /API simulada/);
  assert.equal(requests, 4);
  assert.equal(approvals, 1);
  assert.equal(await fs.readFile(path.join(root, 'fresh.txt'), 'utf8'), 'value\n\n');
  assert.deepEqual(tools.historyStatus(), { undo: 1, redo: 0 });
});

test('limite de 64 KiB continua valendo antes de qualquer tolerância de LF', () => {
  assert.throws(() => parsePatch(add.replace('+value', '+' + 'x'.repeat(64 * 1024))), /64 KiB/);
});
