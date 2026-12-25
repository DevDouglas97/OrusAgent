import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRuntime, EmergencyStop, SafetyError } from '../src/runtime.mjs';
import { runDaemon } from '../src/daemon.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-runtime-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
test('PARAR é detectado antes de qualquer efeito, inclusive symlink pendente', async t => {
  const root = await fixture(t); await fs.mkdir(path.join(root, '.orus')); await fs.symlink('missing-target', path.join(root, '.orus/PARAR'));
  await assert.rejects(createRuntime({ root }), EmergencyStop);
  await assert.rejects(fs.stat(path.join(root, '.orus/logs')));
});
test('runtime protege arquivos, redige segredos e persiste estado/report', async t => {
  const root = await fixture(t), runtime = await createRuntime({ root, secretValues: ['fake-secret-ENV'] });
  const arg = 'fake-secret-ENV ' + 'x'.repeat(700);
  await runtime.log({ tool: 'write_file', args: { content: arg }, result: 'Bearer abc.def', approval: 'automatic', extra: true });
  const row = JSON.parse((await fs.readFile(path.join(root, '.orus/logs/acoes.jsonl'), 'utf8')).trim());
  assert.ok(!JSON.stringify(row).includes('fake-secret-ENV'));
  assert.ok(row.args.content.chars > 0 && row.args.content.sha256); assert.equal(row.approval, 'automatic'); assert.equal(row.extra, undefined);
  await runtime.writeState({ executions: 1, lastExecution: 'date', lastResult: null });
  assert.equal((await runtime.readState()).executions, 1);
  await runtime.ensureBackups();
  const rel = await runtime.writeReport('fake-secret-ENV report', new Date('2024-03-04T05:06:00Z'));
  assert.equal(rel, '.orus/relatorios/2024-03-04-0506.md');
  assert.ok(!(await fs.readFile(path.join(root, rel), 'utf8')).includes('fake-secret-ENV'));
  for (const f of ['.orus/estado.json', '.orus/logs/acoes.jsonl', rel]) assert.equal((await fs.stat(path.join(root, f))).mode & 0o777, 0o600);
});
test('recusa diretórios symlink para logs e backups', async t => {
  let root = await fixture(t); await fs.mkdir(path.join(root, '.orus')); await fs.symlink(os.tmpdir(), path.join(root, '.orus/logs'));
  await assert.rejects(createRuntime({ root }), SafetyError);
  root = await fixture(t); const runtime = await createRuntime({ root }); await fs.symlink(os.tmpdir(), path.join(root, '.orus/backups'));
  await assert.rejects(runtime.ensureBackups(), SafetyError);
});
test('daemon conta falha e segue para próxima rodada, relê arquivo tarefa', async t => {
  const root = await fixture(t), runtime = await createRuntime({ root });
  const task = path.join(root, 'task.md'); await fs.writeFile(task, 'primeira');
  const seen = [], errors = [];
  const result = await runDaemon({ runtime, intervalSeconds: 300, taskFile: task, maxCycles: 2, now: () => new Date('2025-01-01T00:00:00Z'), sleep: async ms => { assert.equal(ms, 300000); }, onError: e => errors.push(e.message), run: async ({ prompt, execution }) => { seen.push([prompt, execution]); if (execution === 1) { await fs.writeFile(task, 'segunda'); throw new Error('falha fake'); } return { summary: 'ok' }; } });
  assert.deepEqual(seen, [['primeira', 1], ['segunda', 2]]); assert.deepEqual(result, { executions: 2, cycles: 2 }); assert.deepEqual(errors, ['falha fake']);
  const state = await runtime.readState(); assert.equal(state.executions, 2); assert.equal(state.lastResult.status, 'ok');
});
test('PARAR verificado entre ciclos impede a segunda execução', async t => {
  const root = await fixture(t), runtime = await createRuntime({ root });
  const task = path.join(root, 'task'); await fs.writeFile(task, 'x'); let calls = 0;
  await assert.rejects(runDaemon({ runtime, intervalSeconds: 300, taskFile: task, maxCycles: 3, sleep: async () => fs.writeFile(path.join(root, '.orus/PARAR'), ''), run: async () => { calls++; return 'ok'; } }), EmergencyStop);
  assert.equal(calls, 1);
});
test('intervalo mínimo validado e estado malformado não executa tarefa', async t => {
  const root = await fixture(t), runtime = await createRuntime({ root }), task = path.join(root, 'task'); await fs.writeFile(task, 'x'); let calls = 0;
  await assert.rejects(runDaemon({ runtime, intervalSeconds: 299, taskFile: task, run: async () => { calls++; return 'ok'; } }), RangeError);
  await fs.writeFile(path.join(root, '.orus/estado.json'), '{bad');
  await assert.rejects(runDaemon({ runtime, intervalSeconds: 300, taskFile: task, maxCycles: 1, run: async () => { calls++; return 'ok'; } }), SafetyError);
  assert.equal(calls, 0);
});
