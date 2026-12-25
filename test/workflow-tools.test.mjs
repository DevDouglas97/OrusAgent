import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTools, definitions } from '../src/tools.mjs';

const temporaryProject = async fn => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-workflow-'));
  try { return await fn(root); }
  finally { await fs.rm(root, { recursive: true, force: true }); }
};
const makeTools = (root, options = {}) => createTools({ root, ...options });
const run = (tools, name, args) => tools.execute(name, args);

 test('plan e --read-only bloqueiam os cinco mutantes, inclusive execução direta; build expõe treze definitions', async () => {
  const mutators = [
    ['write_file', { path: 'a.txt', content: 'x' }],
    ['replace_text', { path: 'a.txt', old_text: 'x', new_text: 'b' }],
    ['run_command', { command: 'touch shell-effect' }],
    ['check_syntax', { path: 'a.js' }],
    ['run_tests', { paths: ['a.test.js'] }],
  ];
  await temporaryProject(async root => {
    await fs.writeFile(path.join(root, 'a.txt'), 'a');
    const tools = await makeTools(root, { mode: 'plan', approve: async () => true });
    assert.equal(tools.definitions.length, 9);
    for (const [name, args] of mutators) await assert.rejects(run(tools, name, args), /somente leitura/i);
    assert.equal((await fs.readFile(path.join(root, 'a.txt'), 'utf8')), 'a');
    assert.equal(tools.historyStatus().undo, 0);
    tools.setMode('build');
    assert.equal(tools.definitions.length, 15);
    for (const [name, args] of mutators) {
      const result = await run(tools, name, args);
      assert.doesNotMatch(result?.error ?? '', /somente leitura/i);
    }
  });
  await temporaryProject(async root => {
    const tools = await makeTools(root, { readOnly: true, approve: async () => true });
    assert.equal(tools.definitions.length, 9);
    assert.throws(() => tools.setMode('build'), /permanente/i);
    for (const [name, args] of mutators) await assert.rejects(run(tools, name, args), /somente leitura/i);
    assert.equal(tools.definitions.length, 9);
  });
});

test('write/replace e undo/redo revertem apenas edições gerenciadas; criar remove e refaz; nova edição limpa redo', async () => temporaryProject(async root => {
  const tools = await makeTools(root, { approve: async () => true, controlApprove: async () => true });
  await run(tools, 'write_file', { path: 'existing.txt', content: 'before' });
  await run(tools, 'replace_text', { path: 'existing.txt', old_text: 'before', new_text: 'after' });
  assert.equal(await fs.readFile(path.join(root, 'existing.txt'), 'utf8'), 'after');
  await tools.undo(); assert.equal(await fs.readFile(path.join(root, 'existing.txt'), 'utf8'), 'before');
  await tools.redo(); assert.equal(await fs.readFile(path.join(root, 'existing.txt'), 'utf8'), 'after');
  await run(tools, 'write_file', { path: 'created.txt', content: 'managed' });
  await tools.undo(); await assert.rejects(fs.access(path.join(root, 'created.txt')));
  await tools.redo(); assert.equal(await fs.readFile(path.join(root, 'created.txt'), 'utf8'), 'managed');
  await tools.undo();
  assert.equal(tools.historyStatus().redo, 1);
  await run(tools, 'write_file', { path: 'another.txt', content: 'new' });
  assert.equal(tools.historyStatus().redo, 0);
}));

test('negação não altera arquivo; conflito externo bloqueia replay sem alteração', async () => temporaryProject(async root => {
  let approve = true;
  const tools = await makeTools(root, { approve: async () => approve, controlApprove: async () => false });
  await fs.writeFile(path.join(root, 'x.txt'), 'old');
  approve = false;
  const denied = await run(tools, 'write_file', { path: 'x.txt', content: 'denied' });
  assert.equal(denied.cancelled, true);
  assert.equal(await fs.readFile(path.join(root, 'x.txt'), 'utf8'), 'old');
  approve = true;
  await run(tools, 'write_file', { path: 'x.txt', content: 'managed' });
  await fs.writeFile(path.join(root, 'x.txt'), 'external');
  await assert.rejects(tools.undo(), /Conflito/);
  assert.equal(await fs.readFile(path.join(root, 'x.txt'), 'utf8'), 'external');
  assert.deepEqual(tools.historyStatus(), { undo: 1, redo: 0 });
}));

test('histórico não é criado por shell e undo nunca reverte efeitos do shell; controlApprove é independente de approve', async () => temporaryProject(async root => {
  let approvals = 0, controls = 0;
  const tools = await makeTools(root, {
    approve: async () => { approvals++; return true; },
    controlApprove: async () => { controls++; return false; },
  });
  const shell = await run(tools, 'run_command', { command: 'printf shell > shell.txt' });
  assert.equal(shell.code, 0);
  assert.equal((await tools.undo()).empty, true);
  assert.equal(await fs.readFile(path.join(root, 'shell.txt'), 'utf8'), 'shell');
  await run(tools, 'write_file', { path: 'managed.txt', content: 'managed' });
  const deniedUndo = await tools.undo();
  assert.equal(deniedUndo.cancelled, true);
  assert.equal(await fs.readFile(path.join(root, 'managed.txt'), 'utf8'), 'managed');
  assert.equal(approvals, 2);
  assert.equal(controls, 1);
}));

test('checkStop é consultado depois da aprovação e antes de write e undo', async () => temporaryProject(async root => {
  let stops = 0;
  const tools = await makeTools(root, {
    approve: async () => true,
    controlApprove: async () => true,
    checkStop: async () => { stops++; if (stops === 4) throw new Error('STOP'); },
  });
  await assert.rejects(run(tools, 'write_file', { path: 'stop.txt', content: 'x' }), /STOP/);
  await assert.rejects(fs.access(path.join(root, 'stop.txt')));
  assert.equal(tools.historyStatus().undo, 0);

  let stopUndo = false;
  const second = await makeTools(root, {
    approve: async () => true,
    controlApprove: async () => { stopUndo = true; return true; },
    checkStop: async () => { if (stopUndo) throw new Error('STOP-UNDO'); },
  });
  await run(second, 'write_file', { path: 'undo.txt', content: 'x' });
  stopUndo = true;
  await assert.rejects(second.undo(), /STOP-UNDO/);
  assert.equal(await fs.readFile(path.join(root, 'undo.txt'), 'utf8'), 'x');
}));

test('symlink e hardlink não podem contornar caminhos protegidos em undo nem redo', async () => temporaryProject(async root => {
  const outside = path.join(root, '..', `orus-outside-${path.basename(root)}`);
  await fs.writeFile(outside, 'outside');
  try {
    for (const kind of ['symlink', 'hardlink']) {
      const tools = await makeTools(root, { approve: async () => true, controlApprove: async () => true });
      const file = `${kind}.txt`;
      await run(tools, 'write_file', { path: file, content: 'managed' });
      await fs.unlink(path.join(root, file));
      if (kind === 'symlink') await fs.symlink(outside, path.join(root, file));
      else await fs.link(outside, path.join(root, file));
      await assert.rejects(tools.undo());
      assert.equal(await fs.readFile(outside, 'utf8'), 'outside');
      await fs.unlink(path.join(root, file));
      // Primeiro consuma a edição de forma segura para colocar a mesma edição no redo.
      const redoTools = await makeTools(root, { approve: async () => true, controlApprove: async () => true });
      await run(redoTools, 'write_file', { path: file, content: 'managed' });
      await redoTools.undo();
      if (kind === 'symlink') await fs.symlink(outside, path.join(root, file));
      else await fs.link(outside, path.join(root, file));
      await assert.rejects(redoTools.redo());
      assert.equal(await fs.readFile(outside, 'utf8'), 'outside');
      await fs.unlink(path.join(root, file));
    }
  } finally { await fs.rm(outside, { force: true }); }
}));

test('initializeInstruction é create-only e sua criação pode ser desfeita pelo histórico', async () => temporaryProject(async root => {
  const tools = await makeTools(root, { controlApprove: async () => true });
  await tools.initializeInstruction('initial');
  assert.equal(await fs.readFile(path.join(root, 'ORUS.md'), 'utf8'), 'initial');
  await assert.rejects(tools.initializeInstruction('replacement'));
  assert.equal(await fs.readFile(path.join(root, 'ORUS.md'), 'utf8'), 'initial');
  await tools.undo();
  await assert.rejects(fs.access(path.join(root, 'ORUS.md')));
  await tools.redo();
  assert.equal(await fs.readFile(path.join(root, 'ORUS.md'), 'utf8'), 'initial');
}));
