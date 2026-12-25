import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { PassThrough } from 'node:stream';
import { createTui } from '../src/tui.mjs';
import { createTools } from '../src/tools.mjs';
const patch = '*** Begin Patch\n*** Update File: a.txt\n@@\n-old\n+new\n*** End Patch\n';
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-patch-tui-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'a.txt'), 'old\n');
  const input = new PassThrough(); input.isTTY = true; input.setRawMode = v => { input.raw = v; };
  const output = new PassThrough(); output.isTTY = true; output.columns = 100; output.rows = 32;
  let screen = ''; output.on('data', chunk => { screen += chunk; });
  const ui = createTui({ input, output, onInterrupt: () => {} });
  t.after(() => ui.close());
  let ready; const awaiting = new Promise(resolve => { ready = resolve; });
  const tools = await createTools({ root, approvalMode: 'automatic', approve: async () => { throw new Error('automatic bypass'); }, onPatchPreview: detail => ui.write('tool', detail), controlApprove: detail => {
    ui.write('approval', detail);
    const answer = ui.question('APROVAR_PATCH: digite sim'); ready();
    return answer.then(s => s.trim().toLowerCase() === 'sim');
  } });
  ui.start();
  return { root, input, output, ui, tools, awaiting, screen: () => screen };
}
for (const answer of ['sim', 'nao', '']) test(`TUI patch waits for explicit manual answer ${JSON.stringify(answer)}`, async t => {
  const x = await fixture(t);
  const p = await x.tools.execute('preview_patch', { patch });
  const applying = x.tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' });
  await x.awaiting;
  assert.equal(await fs.readFile(path.join(x.root, 'a.txt'), 'utf8'), 'old\n');
  assert.match(x.screen(), /\x1b\[38;5;220;48;5;16/);
  assert.match(x.screen(), /-old/); assert.match(x.screen(), /\+new/);
  x.input.emit('keypress', '', { name: 'pageup' });
  assert.equal(await fs.readFile(path.join(x.root, 'a.txt'), 'utf8'), 'old\n');
  x.input.write(answer + '\n');
  const result = await applying;
  assert.equal(result.applied === true, answer === 'sim');
  assert.equal(await fs.readFile(path.join(x.root, 'a.txt'), 'utf8'), answer === 'sim' ? 'new\n' : 'old\n');
  x.ui.close(); assert.equal(x.input.raw, false); assert.match(x.screen(), /\x1b\[\?1049l/);
});
test('TUI EOF during patch approval rejects without changes or history', async t => {
  const x = await fixture(t), p = await x.tools.execute('preview_patch', { patch });
  const applying = x.tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' });
  const rejected = assert.rejects(applying, { code: 'ERR_USE_AFTER_CLOSE' });
  await x.awaiting; x.input.write('\x04'); await rejected;
  assert.equal(await fs.readFile(path.join(x.root, 'a.txt'), 'utf8'), 'old\n');
  assert.deepEqual(x.tools.historyStatus(), { undo: 0, redo: 0 });
  assert.equal(x.input.raw, false);
});
