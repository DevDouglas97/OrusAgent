import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createTui } from '../src/tui.mjs';
import { createTools } from '../src/tools.mjs';

for (const secondAnswer of ['sim', '']) test(`TUI continuation asks again, shows applied/pending and treats ${JSON.stringify(secondAnswer)} independently`, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-continuation-tui-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const input = new PassThrough(); input.isTTY = true; input.setRawMode = v => { input.raw = v; };
  const output = new PassThrough(); output.isTTY = true; output.columns = 100; output.rows = 32;
  let screen = ''; output.on('data', b => { screen += b; });
  const ui = createTui({ input, output, onInterrupt() {} }); t.after(() => ui.close());
  let ready; let waiting = new Promise(r => { ready = r; }); let confirmations = 0;
  const details = [];
  const tools = await createTools({ root, approvalMode: 'automatic', approve: async () => { throw Error('no auto approval'); },
    onPatchPreview: value => ui.write('tool', value), controlApprove: detail => {
      confirmations++; details.push(detail); ui.write('approval', detail);
      const answer = ui.question('APROVAR_PATCH: digite sim'); ready();
      return answer.then(value => value.trim().toLowerCase() === 'sim');
    },
  });
  ui.start();
  const p = await tools.execute('preview_patch', { patch: '*** Begin Patch\n*** Add File: a.txt\n+one\n*** Add File: b.txt\n+two\n*** End Patch\n' });
  const firstTask = tools.execute('apply_patch', { preview_id: p.preview_id, path: 'a.txt' });
  await waiting; input.write('sim\n'); const first = await firstTask;
  assert.equal(first.complete, false); assert.equal(first.applied, true);
  waiting = new Promise(r => { ready = r; });
  const secondTask = tools.execute('apply_patch', { preview_id: first.next_preview_id, path: 'b.txt' });
  await waiting;
  await assert.rejects(fs.access(path.join(root, 'b.txt')));
  assert.equal(confirmations, 2); assert.match(details[1], /APLICADO a.txt/); assert.match(details[1], /PENDENTE b.txt/);
  assert.match(screen, /APLICADO a.txt/); assert.match(screen, /PENDENTE b.txt/);
  input.write(secondAnswer + '\n'); const second = await secondTask;
  assert.equal(second.applied, secondAnswer === 'sim'); assert.equal(second.complete, secondAnswer === 'sim');
  if (secondAnswer === 'sim') assert.equal(await fs.readFile(path.join(root, 'b.txt'), 'utf8'), 'two\n');
  else { assert.equal(second.cancelled, true); await assert.rejects(fs.access(path.join(root, 'b.txt'))); }
  assert.equal(await fs.readFile(path.join(root, 'a.txt'), 'utf8'), 'one\n');
  ui.close(); assert.equal(input.raw, false); assert.match(screen, /\x1b\[\?1049l/);
});
