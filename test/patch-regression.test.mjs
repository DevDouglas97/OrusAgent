import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTools, definitions } from '../src/tools.mjs';
import { createRuntime } from '../src/runtime.mjs';
import { parsePatch, applyFilePatch, renderPatchPreview } from '../src/patch.mjs';
const patch = body => `*** Begin Patch\n${body}*** End Patch\n`;
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-patch-reg-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('patch preview audit omits complete source patch and diff', async t => {
  const root = await fixture(t), source = 'private-source-not-a-secret-pattern-9834';
  const runtime = await createRuntime({ root });
  const tools = await createTools({ root, audit: runtime.log, checkStop: runtime.checkStop });
  const result = await tools.execute('preview_patch', { patch: patch(`*** Add File: new.txt\n+${source}\n`) });
  assert.match(result.diff, new RegExp(source));
  const log = await fs.readFile(path.join(root, '.orus/logs/acoes.jsonl'), 'utf8');
  assert.equal(log.includes(source), false);
  const row = JSON.parse(log.trim());
  assert.ok(row.args.patch_bytes > 0); assert.ok(row.result.diff_chars > 0);
  assert.equal(row.approval, 'not_required');
});

test('complete diff is rejected instead of truncated when exceeding visual bounds', async t => {
  const root = await fixture(t);
  const original = 'x'.repeat(25_000) + '\n';
  await fs.writeFile(path.join(root, 'a'), original);
  const tools = await createTools({ root });
  await assert.rejects(tools.execute('preview_patch', { patch: patch(`*** Update File: a\n@@\n-${'x'.repeat(25_000)}\n+${'y'.repeat(25_000)}\n`) }), /Diff completo/);
  assert.equal(await fs.readFile(path.join(root, 'a'), 'utf8'), original);
  assert.deepEqual(tools.historyStatus(), { undo: 0, redo: 0 });
});

test('blank lines are supported and complete diff uses actual -/+ prefixes', () => {
  const [entry] = parsePatch(patch('*** Add File: a\n+one\n+\n+three\n'));
  const after = applyFilePatch(entry, null);
  assert.equal(after, 'one\n\nthree\n');
  const diff = renderPatchPreview([{ ...entry, before: null, after }]);
  assert.equal(diff, '--- /dev/null\n+++ a\n@@ -0,0 +1,3 @@\n+one\n+\n+three\n');
});

test('C1 and bidi spoofing are rejected before terminal previews', () => {
  for (const control of ['\u009b', '\u009d', '\u202e', '\u2066', '\u061c']) {
    assert.throws(() => parsePatch(patch(`*** Add File: file\n+${control}unsafe\n`)), /control/);
  }
});

test('preserved catalog ordering keeps thirteen original tool names and adds only two', () => {
  assert.deepEqual(definitions.slice(0, 13).map(d => d.function.name), ['list_files', 'read_file', 'write_file', 'replace_text', 'run_command', 'find_files', 'search_text', 'read_lines', 'preview_edit', 'project_info', 'check_syntax', 'run_tests', 'question']);
  assert.deepEqual(definitions.slice(13).map(d => d.function.name), ['preview_patch', 'apply_patch']);
});

for (const deniedTool of ['apply_patch', 'write_file', 'replace_text', '*']) test(`auto cannot bypass effective denial of ${deniedTool}`, async t => {
  const root = await fixture(t); let controls = 0, automatic = 0;
  const rules = { [deniedTool]: 'deny' };
  if (deniedTool === '*') { rules.preview_patch = 'ask'; rules.apply_patch = 'ask'; }
  const tools = await createTools({ root, permissionPolicy: { version: 1, tools: rules }, approvalMode: 'automatic', approve: async () => { automatic++; return true; }, controlApprove: async () => { controls++; return true; } });
  const p = await tools.execute('preview_patch', { patch: patch('*** Add File: a\n+hello\n') });
  const before = controls;
  await assert.rejects(tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a' }), /negada/);
  assert.equal(controls, before); assert.equal(automatic, 0);
  await assert.rejects(fs.access(path.join(root, 'a')));
});

test('manual denial consumes preview without creating files or history', async t => {
  const root = await fixture(t);
  const tools = await createTools({ root, approvalMode: 'automatic', approve: async () => true, controlApprove: async () => false });
  const p = await tools.execute('preview_patch', { patch: patch('*** Add File: a\n+hello\n') });
  assert.equal((await tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a' })).cancelled, true);
  await assert.rejects(tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a' }), /consumida/);
  assert.deepEqual(await fs.readdir(root), []);
  assert.deepEqual(tools.historyStatus(), { undo: 0, redo: 0 });
});

test('conflict in unselected target during approval prevents selected commit', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'b'), 'old\n');
  const tools = await createTools({ root, controlApprove: async () => { await fs.writeFile(path.join(root, 'b'), 'external\n'); return true; } });
  const p = await tools.execute('preview_patch', { patch: patch('*** Add File: a\n+hello\n*** Update File: b\n@@\n-old\n+new\n') });
  await assert.rejects(tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a' }), /Conflito/);
  await assert.rejects(fs.access(path.join(root, 'a')));
  assert.equal(await fs.readFile(path.join(root, 'b'), 'utf8'), 'external\n');
  assert.deepEqual(tools.historyStatus(), { undo: 0, redo: 0 });
});

test('plan/read-only permits preview but blocks apply even automatic direct calls', async t => {
  const root = await fixture(t);
  for (const restriction of [{ mode: 'plan' }, { readOnly: true }]) {
    const tools = await createTools({ root, ...restriction, approvalMode: 'automatic', approve: async () => true, controlApprove: async () => true });
    const p = await tools.execute('preview_patch', { patch: patch('*** Add File: a\n+hello\n') });
    assert.equal(tools.definitions.length, 9);
    assert.ok(!tools.definitions.some(d => d.function.name === 'apply_patch'));
    await assert.rejects(tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a' }), /somente leitura/);
  }
  assert.deepEqual(await fs.readdir(root), []);
});
