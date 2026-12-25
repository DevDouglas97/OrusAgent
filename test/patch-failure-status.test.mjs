import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPatchWorkflow } from '../src/patch-workflow.mjs';
import { createTools } from '../src/tools.mjs';

const patch = '*** Begin Patch\n*** Update File: a.txt\n@@\n-old\n+new\n*** Update File: b.txt\n@@\n-old\n+new\n*** End Patch\n';
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-patch-failure-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'a.txt'), 'old\n');
  await fs.writeFile(path.join(root, 'b.txt'), 'old\n');
  return root;
}
const readAt = (root, file) => fs.readFile(path.join(root, file), 'utf8');
function workflow(root, overrides = {}) {
  return createPatchWorkflow({ root, resolveSafe: async r => path.join(root, r), read: f => fs.readFile(f, 'utf8'), checkStop: async () => {}, confirm: async () => true, readOnly: () => false, denied: () => false, track() {}, onPatchPreview: async () => {}, ...overrides });
}

test('postcommit conflict preserves applied truth and never rolls back external changes', async t => {
  const root = await fixture(t); let tracked;
  const flow = workflow(root, { track(edit) { tracked = edit; writeFileSync(path.join(root, 'b.txt'), 'external\n'); } });
  const p = await flow.execute('preview_patch', { patch });
  const r = await flow.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' });
  assert.equal(r.applied, true); assert.equal(r.changed, true); assert.equal(r.complete, false);
  assert.equal(r.status, 'partially_applied'); assert.equal(r.next_preview_id, null);
  assert.match(r.continuation_warning, /já aplicado.*sem rollback/i);
  assert.deepEqual(r.remaining_not_applied, ['b.txt']);
  assert.equal(tracked.before, 'old\n'); assert.equal(tracked.after, 'new\n');
  assert.equal(await readAt(root, 'a.txt'), 'new\n'); assert.equal(await readAt(root, 'b.txt'), 'external\n');
  await assert.rejects(flow.execute('apply_patch', { preview_id: p.preview_id, path: 'b.txt' }), /consumida/);
});

test('postcommit snapshot read failure reports the written file, not a failed write', async t => {
  const root = await fixture(t); let committed = false;
  const flow = workflow(root, { track() { committed = true; }, read: async f => {
    if (committed && f === path.join(root, 'a.txt')) throw new Error('synthetic read error');
    return fs.readFile(f, 'utf8');
  } });
  const p = await flow.execute('preview_patch', { patch });
  const r = await flow.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' });
  assert.equal(r.written, 'a.txt'); assert.equal(r.applied, true); assert.equal(r.next_preview_id, null);
  assert.match(r.continuation_warning, /synthetic read error/);
  assert.equal(await readAt(root, 'a.txt'), 'new\n'); assert.equal(await readAt(root, 'b.txt'), 'old\n');
});

test('history failure after commit reports applied truth and withholds continuation', async t => {
  const root = await fixture(t);
  const flow = workflow(root, { track() { throw new Error('synthetic history failure'); } });
  const p = await flow.execute('preview_patch', { patch });
  const r = await flow.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' });
  assert.equal(r.applied, true); assert.equal(r.complete, false); assert.equal(r.next_preview_id, null);
  assert.match(r.history_warning, /já aplicado.*undo\/redo falhou/);
  assert.equal(await readAt(root, 'a.txt'), 'new\n');
});

for (const restriction of ['readOnly', 'denied']) test(`late ${restriction} after manual approval prevents commit`, async t => {
  const root = await fixture(t); let blocked = false;
  const flow = workflow(root, { [restriction]: () => blocked, confirm: async () => { blocked = true; return true; } });
  const p = await flow.execute('preview_patch', { patch });
  await assert.rejects(flow.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' }), /bloqueou/);
  assert.equal(await readAt(root, 'a.txt'), 'old\n');
  await assert.rejects(flow.execute('apply_patch', { preview_id: p.preview_id, path: 'b.txt' }), /bloqueou|negada|leitura/);
});

test('audit failure after a partial commit explicitly identifies applied and pending files', async t => {
  const root = await fixture(t);
  const tools = await createTools({ root, controlApprove: async () => true, audit: async row => {
    if (row.tool === 'apply_patch') throw new Error('synthetic audit failure');
  } });
  const p = await tools.execute('preview_patch', { patch });
  await assert.rejects(tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' }), error => {
    assert.equal(error.name, 'PatchCommittedAuditError'); assert.equal(error.applied, true);
    assert.equal(error.written, 'a.txt'); assert.deepEqual(error.remaining_not_applied, ['b.txt']);
    assert.match(error.message, /já aplicado.*a.txt.*auditoria falhou.*Não repita.*b.txt/);
    return true;
  });
  assert.equal(await readAt(root, 'a.txt'), 'new\n'); assert.equal(await readAt(root, 'b.txt'), 'old\n');
  assert.deepEqual(tools.historyStatus(), { undo: 1, redo: 0 });
  await tools.undo(); assert.equal(await readAt(root, 'a.txt'), 'old\n');
});

test('late emergency stop stays fatal even when the patch was already committed', async t => {
  const root = await fixture(t);
  const tools = await createTools({ root, controlApprove: async () => true, audit: async row => {
    if (row.tool === 'apply_patch') { const error = new Error('synthetic stop'); error.name = 'EmergencyStop'; throw error; }
  } });
  const p = await tools.execute('preview_patch', { patch });
  await assert.rejects(tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' }), error => error.name === 'EmergencyStop' && error.applied === true && /já aplicado/.test(error.message));
  assert.equal(await readAt(root, 'a.txt'), 'new\n');
});
