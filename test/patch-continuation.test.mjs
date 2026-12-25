import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTools } from '../src/tools.mjs';

const patch = body => `*** Begin Patch\n${body}*** End Patch\n`;
const add = (file, content) => `*** Add File: ${file}\n${content.split('\n').map(x => `+${x}`).join('\n')}\n`;
const update = (file, before, after) => `*** Update File: ${file}\n@@\n-${before}\n+${after}\n`;
const threeFiles = patch(`${update('a.txt', 'old-a', 'new-a')}${update('b.txt', 'old-b', 'new-b')}${add('c.txt', 'new-c')}`);
async function project(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-patch-continuation-'));
  try {
    await fs.mkdir(path.join(root, '.orus/backups'), { recursive: true });
    await fs.writeFile(path.join(root, 'a.txt'), 'old-a\n');
    await fs.writeFile(path.join(root, 'b.txt'), 'old-b\n');
    return await fn(root);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}
const read = (root, file) => fs.readFile(path.join(root, file), 'utf8');
const toolset = (root, options = {}) => createTools({ root, approvalMode: 'automatic', approve: async () => { throw Error('automatic approval must not be used'); }, controlApprove: async () => true, ...options });
const statuses = (...pairs) => pairs.map(([path, status]) => ({ path, status }));

 test('preview schema offers exactly the two string inputs; three-file plan applies one manually at a time and rotates continuation ids', async () => project(async root => {
  let automatic = 0, manual = 0;
  const tools = await createTools({ root, approvalMode: 'automatic', approve: async () => { automatic++; return true; }, controlApprove: async () => { manual++; return true; } });
  const defs = tools.definitions ?? tools.toolDefinitions ?? [];
  const schema = defs.find(x => x.function?.name === 'preview_patch')?.function?.parameters;
  if (schema) assert.deepEqual(schema, { type: 'object', properties: { patch: { type: 'string', minLength: 1, description: 'Campo canônico: texto UTF-8 completo Begin/End Patch com LF real entre linhas; LF após End Patch opcional. No JSON, serialize quebras uma vez, não envie barra+n literal. Não combinar com patch_bytes.' }, patch_bytes: { type: 'string', minLength: 1, description: 'Alias explícito de patch: o mesmo texto completo, NÃO contagem de bytes, array ou base64. Não combinar com patch.' } }, required: [], additionalProperties: false, oneOf: [{ required: ['patch'] }, { required: ['patch_bytes'] }] });
  const p = await tools.execute('preview_patch', { patch: threeFiles });
  assert.equal(p.changed, false); assert.ok(p.plan_id); assert.ok(p.preview_id);
  assert.deepEqual(p.file_statuses, statuses(['a.txt', 'pending'], ['b.txt', 'pending'], ['c.txt', 'pending']));
  const first = await tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' });
  assert.equal(first.applied, true); assert.equal(first.changed, true); assert.equal(first.complete, false); assert.equal(first.status, 'partially_applied');
  assert.deepEqual(first.remaining_not_applied, ['b.txt', 'c.txt']); assert.equal(first.plan_id, p.plan_id); assert.notEqual(first.next_preview_id, p.preview_id);
  assert.deepEqual(first.file_statuses, statuses(['a.txt', 'applied'], ['b.txt', 'pending'], ['c.txt', 'pending']));
  await assert.rejects(tools.execute('apply_patch', { preview_id: p.preview_id, path: 'b.txt' }), /ausente|expirada|consumida|inválid/i);
  const second = await tools.execute('apply_patch', { preview_id: first.next_preview_id, path: 'c.txt' });
  assert.equal(second.plan_id, p.plan_id); assert.equal(second.status, 'partially_applied'); assert.equal(second.complete, false); assert.notEqual(second.next_preview_id, first.next_preview_id);
  const third = await tools.execute('apply_patch', { preview_id: second.next_preview_id, path: 'b.txt' });
  assert.equal(third.status, 'complete'); assert.equal(third.complete, true); assert.equal(third.next_preview_id, null);
  assert.deepEqual(third.remaining_not_applied, []); assert.equal(await read(root, 'a.txt'), 'new-a\n'); assert.equal(await read(root, 'b.txt'), 'new-b\n'); assert.equal(await read(root, 'c.txt'), 'new-c\n');
  assert.equal(automatic, 0); assert.equal(manual, 3);
}));

test('manual denial cancels without continuation or mutation and consumes the preview', async () => project(async root => {
  const tools = await toolset(root, { controlApprove: async () => false });
  const p = await tools.execute('preview_patch', { patch: threeFiles });
  const r = await tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' });
  assert.equal(r.cancelled, true); assert.equal(r.changed, false); assert.equal(r.complete, false); assert.equal(r.status, 'cancelled'); assert.equal(r.next_preview_id, null);
  assert.equal(await read(root, 'a.txt'), 'old-a\n');
  await assert.rejects(tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' }), /ausente|expirada|consumida|inválid/i);
}));

test('revalidates every target before continuation approval: external content, metadata and symlink changes conflict', async () => project(async root => {
  let mutate = async () => {};
  const tools = await toolset(root, { controlApprove: async () => true });
  for (const mutation of [
    async () => fs.writeFile(path.join(root, 'b.txt'), 'external\n'),
    async () => fs.chmod(path.join(root, 'b.txt'), 0o600),
    async () => { await fs.rename(path.join(root, 'b.txt'), path.join(root, 'b.original')); await fs.symlink('b.original', path.join(root, 'b.txt')); },
  ]) {
    await fs.writeFile(path.join(root, 'a.txt'), 'old-a\n'); await fs.rm(path.join(root, 'b.txt'), { force: true }); await fs.rm(path.join(root, 'b.original'), { force: true }); await fs.writeFile(path.join(root, 'b.txt'), 'old-b\n');
    const p = await tools.execute('preview_patch', { patch: threeFiles });
    const r = await tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' });
    await mutation();
    await assert.rejects(tools.execute('apply_patch', { preview_id: r.next_preview_id, path: 'c.txt' }), /Conflito|conflito|linked|regular|simbólicos/i); assert.equal(await read(root, 'a.txt'), 'new-a\n');
  }
}));

test('continuation snapshots applied files too: undo/redo of committed target invalidates it', async () => project(async root => {
  const tools = await toolset(root); const p = await tools.execute('preview_patch', { patch: threeFiles });
  const r = await tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' });
  await tools.undo();
  await assert.rejects(tools.execute('apply_patch', { preview_id: r.next_preview_id, path: 'b.txt' }), /Conflito|conflito/i);
  const fresh = await toolset(root); const p2 = await fresh.execute('preview_patch', { patch: threeFiles });
  const r2 = await fresh.execute('apply_patch', { preview_id: p2.preview_id, path: 'a.txt' });
  await fresh.undo(); await fresh.redo();
  await assert.rejects(fresh.execute('apply_patch', { preview_id: r2.next_preview_id, path: 'b.txt' }), /Conflito|conflito/i);
}));

test('mutation in controlApprove is caught before commit and consumes token', async () => project(async root => {
  let once = false; const tools = await toolset(root, { controlApprove: async () => { if (!once) { once = true; await fs.writeFile(path.join(root, 'b.txt'), 'raced\n'); } return true; } });
  const p = await tools.execute('preview_patch', { patch: threeFiles });
  await assert.rejects(tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' }), /Conflito/i);
  assert.equal(await read(root, 'a.txt'), 'old-a\n');
  await assert.rejects(tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' }), /ausente|expirada|consumida|inválid/i);
}));

test('plan mode, read-only, and permission denies block application', async () => project(async root => {
  for (const opts of [{ readOnly: true }, { permissionPolicy: { version: 1, tools: { apply_patch: 'deny', write_file: 'deny', replace_text: 'deny' } } }]) {
    const tools = await toolset(root, opts); const p = await tools.execute('preview_patch', { patch: threeFiles });
    await assert.rejects(tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' }), /negada|denied|bloqueou|read.only|somente leitura/i);
    assert.equal(await read(root, 'a.txt'), 'old-a\n');
  }
}));

test('preview token capacity is four; oldest is expired and tokens are single-use', async () => project(async root => {
  const tools = await toolset(root); const previews = [];
  for (let i = 0; i < 5; i++) previews.push(await tools.execute('preview_patch', { patch: patch(add(`f${i}.txt`, `v${i}`)) }));
  await assert.rejects(tools.execute('apply_patch', { preview_id: previews[0].preview_id, path: 'f0.txt' }), /ausente|expirada|consumida|inválid/i);
  const r = await tools.execute('apply_patch', { preview_id: previews[1].preview_id, path: 'f1.txt' });
  assert.equal(r.applied, true); assert.equal(r.complete, true);
  await assert.rejects(tools.execute('apply_patch', { preview_id: previews[1].preview_id, path: 'f1.txt' }), /ausente|expirada|consumida|inválid/i);
}));

test('same-token concurrent applies cannot both commit the same file', async () => project(async root => {
  let release; const gate = new Promise(resolve => { release = resolve; }); let entered; const started = new Promise(resolve => { entered = resolve; });
  let calls = 0; const tools = await toolset(root, { controlApprove: async () => { calls++; if (calls === 1) { entered(); await gate; } return true; } });
  const p = await tools.execute('preview_patch', { patch: patch(add('race.txt', 'single')) });
  const one = tools.execute('apply_patch', { preview_id: p.preview_id, path: 'race.txt' }); await started;
  const two = tools.execute('apply_patch', { preview_id: p.preview_id, path: 'race.txt' }); release();
  const outcomes = await Promise.allSettled([one, two]);
  assert.equal(outcomes.filter(x => x.status === 'fulfilled' && x.value.applied === true).length, 1);
  assert.equal(await read(root, 'race.txt'), 'single\n');
}));
