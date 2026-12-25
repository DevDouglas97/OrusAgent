import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTools } from '../src/tools.mjs';

const patch = body => `*** Begin Patch\n${body}*** End Patch\n`;
const add = (file, content = 'hello') => patch(`*** Add File: ${file}\n${content.split('\n').map(x => `+${x}`).join('\n')}\n`);
const update = (file, oldText, newText) => patch(`*** Update File: ${file}\n@@\n-${oldText}\n+${newText}\n`);
async function project(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-patch-workflow-'));
  try { await fs.mkdir(path.join(root, '.orus/backups'), { recursive: true }); return await fn(root); }
  finally { await fs.rm(root, { recursive: true, force: true }); }
}
const text = async (root, name) => fs.readFile(path.join(root, name), 'utf8');

test('preview é completa e não altera; aplicação manual consome prévia e altera somente alvo escolhido', async () => project(async root => {
  let automaticApprovals = 0, manualApprovals = 0, shown;
  const tools = await createTools({ root, approvalMode: 'automatic', approve: async () => { automaticApprovals++; return true; }, controlApprove: async detail => { manualApprovals++; assert.match(detail, /APENAS a.txt/); return true; }, onPatchPreview: value => { shown = value; } });
  const patchText = patch('*** Add File: a.txt\n+one\n*** Add File: b.txt\n+two\n');
  const preview = await tools.execute('preview_patch', { patch: patchText });
  assert.equal(preview.changed, false); assert.equal(preview.truncated, false); assert.match(preview.diff, /a\.txt/); assert.match(shown, /PRÉVIA COMPLETA/);
  assert.deepEqual(await fs.readdir(root), ['.orus']);
  const result = await tools.execute('apply_patch', { preview_id: preview.preview_id, path: 'a.txt' });
  assert.equal(result.applied, true); assert.deepEqual(result.remaining_not_applied, ['b.txt']);
  assert.equal(await text(root, 'a.txt'), 'one\n'); await assert.rejects(fs.access(path.join(root, 'b.txt')));
  assert.equal(manualApprovals, 1); assert.equal(automaticApprovals, 0);
  await assert.rejects(tools.execute('apply_patch', { preview_id: preview.preview_id, path: 'a.txt' }), /prévia ausente|expirada|consumida/i);
}));

test('bad ids/arguments/targets rejected; policy denial wins over automatic approval', async () => project(async root => {
  const tools = await createTools({ root, approvalMode: 'automatic', permissionPolicy: { version: 1, tools: { apply_patch: 'deny', write_file: 'deny', replace_text: 'deny' } }, approve: async () => true, controlApprove: async () => true });
  await assert.rejects(tools.execute('preview_patch', { patch: add('x.txt'), surprise: 1 }), /Argumentos desconhecidos/);
  const ok = await tools.execute('preview_patch', { patch: add('x.txt') });
  await assert.rejects(tools.execute('apply_patch', { preview_id: 'no-such-id', path: 'x.txt' }), /negada|denied/i);
  assert.equal(await fs.stat(path.join(root, 'x.txt')).then(() => true, () => false), false);
  const permissive = await createTools({ root, controlApprove: async () => false });
  const p = await permissive.execute('preview_patch', { patch: add('x.txt') });
  await assert.rejects(permissive.execute('apply_patch', { preview_id: p.preview_id, path: 'not-listed' }), /Alvo não consta/);
  await assert.rejects(permissive.execute('apply_patch', { preview_id: p.preview_id, path: 'x.txt', extra: true }), /Argumentos desconhecidos|obrigatórios/);
  assert.ok(ok.preview_id);
}));

test('revalida qualquer alvo antes da aprovação; cancelamento/stop não grava', async () => project(async root => {
  await fs.writeFile(path.join(root, 'a.txt'), 'old\n'); await fs.writeFile(path.join(root, 'b.txt'), 'old\n');
  let controls = 0;
  const tools = await createTools({ root, controlApprove: async () => { controls++; return true; } });
  const p = await tools.execute('preview_patch', { patch: patch('*** Update File: a.txt\n@@\n-old\n+new\n*** Update File: b.txt\n@@\n-old\n+new\n') });
  await fs.writeFile(path.join(root, 'b.txt'), 'external\n');
  await assert.rejects(tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' }), /Conflito/);
  assert.equal(controls, 0); assert.equal(await text(root, 'a.txt'), 'old\n');
  let stop = false;
  const stopped = await createTools({ root, checkStop: async () => { if (stop) throw new Error('STOP'); }, controlApprove: async () => { stop = true; return true; } });
  const p2 = await stopped.execute('preview_patch', { patch: update('a.txt', 'old', 'new') });
  await assert.rejects(stopped.execute('apply_patch', { preview_id: p2.preview_id, path: 'a.txt' }), /STOP/);
  assert.equal(await text(root, 'a.txt'), 'old\n');
}));

test('caminhos inseguros, pasta ausente, binário e limite da prévia são recusados sem escrita', async () => project(async root => {
  const tools = await createTools({ root, controlApprove: async () => true });
  await assert.rejects(tools.execute('preview_patch', { patch: add('missing/file.txt') }));
  await fs.writeFile(path.join(root, 'binary'), Buffer.from([0, 1, 2]));
  await assert.rejects(tools.execute('preview_patch', { patch: update('binary', 'x', 'y') }));
  await fs.writeFile(path.join(root, 'secret.pem'), 'secret');
  await assert.rejects(tools.execute('preview_patch', { patch: update('secret.pem', 'secret', 'other') }));
  await fs.writeFile(path.join(root, 'large.txt'), `${'first\n'}${'x\n'.repeat(12_000)}`);
  await assert.rejects(tools.execute('preview_patch', { patch: update('large.txt', 'first', 'unique') }), /48\.000 bytes|8\.000 linhas/);
  assert.equal(await text(root, 'secret.pem'), 'secret');
}));

test('patch undo/redo são gerenciados; nova edição limpa redo', async () => project(async root => {
  const tools = await createTools({ root, controlApprove: async () => true });
  const p = await tools.execute('preview_patch', { patch: add('new.txt', 'first') });
  await tools.execute('apply_patch', { preview_id: p.preview_id, path: 'new.txt' });
  assert.equal(await text(root, 'new.txt'), 'first\n');
  await tools.undo(); await assert.rejects(fs.access(path.join(root, 'new.txt')));
  await tools.redo(); assert.equal(await text(root, 'new.txt'), 'first\n');
  await tools.undo();
  const p2 = await tools.execute('preview_patch', { patch: add('other.txt', 'next') });
  await tools.execute('apply_patch', { preview_id: p2.preview_id, path: 'other.txt' });
  assert.equal(tools.historyStatus().redo, 0);
}));
