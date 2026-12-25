import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTools } from '../src/tools.mjs';
const patch = '*** Begin Patch\n*** Update File: a.txt\n@@\n-old\n+new\n*** Update File: b.txt\n@@\n-old\n+new\n*** End Patch\n';
async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-partial-safety-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const file of ['a.txt', 'b.txt']) await fs.writeFile(path.join(root, file), 'old\n');
  const tools = await createTools({ root, controlApprove: async () => true, ...options });
  const p = await tools.execute('preview_patch', { patch });
  const first = await tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' });
  return { root, tools, p, first };
}
const text = (root, file) => fs.readFile(path.join(root, file), 'utf8');

test('denial of a continuation leaves the earlier commit, reports both file states and consumes token', async t => {
  let approvals = 0;
  const { root, tools, first } = await fixture(t, { controlApprove: async () => ++approvals === 1 });
  const r = await tools.execute('apply_patch', { preview_id: first.next_preview_id, path: 'b.txt' });
  assert.equal(r.cancelled, true); assert.equal(r.changed, false); assert.equal(r.complete, false);
  assert.deepEqual(r.file_statuses, [{ path: 'a.txt', status: 'applied' }, { path: 'b.txt', status: 'pending' }]);
  assert.deepEqual(r.remaining_not_applied, ['b.txt']); assert.equal(r.next_preview_id, null);
  assert.equal(await text(root, 'a.txt'), 'new\n'); assert.equal(await text(root, 'b.txt'), 'old\n');
  await assert.rejects(tools.execute('apply_patch', { preview_id: first.next_preview_id, path: 'b.txt' }), /consumida/);
});

test('stop during second confirmation never rolls back first file or writes second', async t => {
  let stop = false, approvals = 0;
  const { root, tools, first } = await fixture(t, { checkStop: async () => {
    if (stop) { const e = new Error('STOP'); e.name = 'EmergencyStop'; throw e; }
  }, controlApprove: async () => { if (++approvals === 2) stop = true; return true; } });
  await assert.rejects(tools.execute('apply_patch', { preview_id: first.next_preview_id, path: 'b.txt' }), /STOP/);
  assert.equal(await text(root, 'a.txt'), 'new\n'); assert.equal(await text(root, 'b.txt'), 'old\n');
  assert.deepEqual(tools.historyStatus(), { undo: 1, redo: 0 });
  stop = false;
  await assert.rejects(tools.execute('apply_patch', { preview_id: first.next_preview_id, path: 'b.txt' }), /consumida/);
});

test('actual unsafe backup failure on second file preserves first commit, pending target and external directory', async t => {
  const { root, tools, first } = await fixture(t);
  const backup = path.join(root, '.orus', 'backups');
  await fs.rename(backup, backup + '-original');
  const elsewhere = path.join(root, 'external-backups'); await fs.mkdir(elsewhere);
  await fs.symlink(elsewhere, backup);
  await assert.rejects(tools.execute('apply_patch', { preview_id: first.next_preview_id, path: 'b.txt' }));
  assert.equal(await text(root, 'a.txt'), 'new\n'); assert.equal(await text(root, 'b.txt'), 'old\n');
  assert.deepEqual(await fs.readdir(elsewhere), []);
  assert.equal((await fs.readdir(root)).some(n => n.startsWith('.orus-patch-')), false);
  assert.deepEqual(tools.historyStatus(), { undo: 1, redo: 0 });
  await assert.rejects(tools.execute('apply_patch', { preview_id: first.next_preview_id, path: 'b.txt' }), /consumida/);
});

test('a mode transition to plan blocks continuation and undo; return to build requires a fresh manual approval', async t => {
  let approvals = 0;
  const { root, tools, first } = await fixture(t, { controlApprove: async () => { approvals++; return true; } });
  tools.setMode('plan');
  assert.equal(tools.definitions.length, 9);
  await assert.rejects(tools.execute('apply_patch', { preview_id: first.next_preview_id, path: 'b.txt' }), /somente leitura/);
  await assert.rejects(tools.undo(), /somente leitura/);
  assert.equal(approvals, 1);
  tools.setMode('build');
  const r = await tools.execute('apply_patch', { preview_id: first.next_preview_id, path: 'b.txt' });
  assert.equal(r.complete, true); assert.equal(approvals, 2);
  assert.equal(await text(root, 'b.txt'), 'new\n');
});

test('per-file undo/redo unwinds the completed plan one edit at a time; redo clears on a new edit', async t => {
  const { root, tools, first } = await fixture(t);
  await tools.execute('apply_patch', { preview_id: first.next_preview_id, path: 'b.txt' });
  assert.deepEqual(tools.historyStatus(), { undo: 2, redo: 0 });
  await tools.undo(); assert.equal(await text(root, 'b.txt'), 'old\n'); assert.equal(await text(root, 'a.txt'), 'new\n');
  await tools.undo(); assert.equal(await text(root, 'a.txt'), 'old\n');
  await tools.redo(); await tools.redo();
  assert.equal(await text(root, 'a.txt'), 'new\n'); assert.equal(await text(root, 'b.txt'), 'new\n');
  await tools.undo();
  const p = await tools.execute('preview_patch', { patch: '*** Begin Patch\n*** Add File: c.txt\n+third\n*** End Patch\n' });
  await tools.execute('apply_patch', { preview_id: p.preview_id, path: 'c.txt' });
  assert.equal(tools.historyStatus().redo, 0);
});
