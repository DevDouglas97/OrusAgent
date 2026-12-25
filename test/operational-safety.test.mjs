import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRuntime, EmergencyStop, SafetyError } from '../src/runtime.mjs';
import { runDaemon } from '../src/daemon.mjs';
import { runTask } from '../src/agent.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-safety-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, runtime: await createRuntime({ root, secretValues: ['fake-private-marker'] }) };
}

test('auditoria remove segredos aninhados antes de truncar e não serializa ambiente', async t => {
  const { root, runtime } = await fixture(t);
  await runtime.log({ tool: 'run_command', args: { content: 'x'.repeat(490) + 'fake-private-marker', env: { ANY: 'not-for-log' } }, result: { code: 7, output: 'x'.repeat(3000) + 'fake-private-marker', nested: { password: 'another-fake-password' }, environment: { ANY: 'not-for-log' } }, approval: 'automatic', environment: { ANY: 'not-for-log' } });
  const raw = await fs.readFile(path.join(root, '.orus/logs/acoes.jsonl'), 'utf8');
  const row = JSON.parse(raw);
  assert.equal(row.result.code, 7); assert.equal(row.args.content.chars > 0, true); assert.match(row.args.content.sha256, /^[0-9a-f]{64}$/); assert.equal(row.result.output.length, 2000);
  for (const secret of ['fake-private-marker', 'another-fake-password', 'not-for-log']) assert.ok(!raw.includes(secret));
  assert.equal(row.args.env, undefined); assert.equal(row.environment, undefined);
});

test('auditoria e estado rejeitam links sem modificar o alvo', async t => {
  const { root, runtime } = await fixture(t);
  const target = path.join(root, 'target'); await fs.writeFile(target, 'original');
  await fs.symlink(target, path.join(root, '.orus/logs/acoes.jsonl'));
  await assert.rejects(runtime.log({ tool: 'example' }), SafetyError);
  assert.equal(await fs.readFile(target, 'utf8'), 'original');
  await fs.link(target, path.join(root, '.orus/estado.json'));
  await assert.rejects(runtime.readState(), SafetyError);
  await assert.rejects(runtime.writeState({ executions: 1 }), SafetyError);
  assert.equal(await fs.readFile(target, 'utf8'), 'original');
});

test('tarefa ausente gera estado/log de erro e próxima tentativa funciona', async t => {
  const { root, runtime } = await fixture(t);
  const taskFile = path.join(root, 'task.txt');
  let runs = 0, errors = 0;
  await runDaemon({ runtime, intervalSeconds: 300, taskFile, maxCycles: 2,
    sleep: async () => fs.writeFile(taskFile, 'agora existe'),
    onError: async () => { errors++; },
    run: async ({ prompt, execution }) => { runs++; assert.equal(prompt, 'agora existe'); assert.equal(execution, 2); return 'concluído'; },
  });
  const rows = (await fs.readFile(path.join(root, '.orus/logs/acoes.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(rows[0].result.status, 'error'); assert.equal(rows[1].result.status, 'ok');
  assert.equal(errors, 1); assert.equal(runs, 1); assert.equal((await runtime.readState()).executions, 2);
});

test('PARAR criado após ferramenta impede a rodada seguinte da API', async t => {
  const { root, runtime } = await fixture(t);
  let requests = 0, actions = 0;
  const tools = { definitions: [], execute: async () => { actions++; await fs.writeFile(path.join(root, '.orus/PARAR'), ''); return {}; } };
  await assert.rejects(runTask({ prompt: 'teste', tools, checkStop: runtime.checkStop, onText: () => {}, request: async () => {
    requests++;
    return { message: { role: 'assistant', content: null, tool_calls: [{ id: 'once', type: 'function', function: { name: 'example', arguments: '{}' } }] } };
  } }), EmergencyStop);
  assert.equal(requests, 1); assert.equal(actions, 1);
});

test('falha crítica não é convertida em mensagem para permitir mais ações', async () => {
  let requests = 0;
  const tools = { definitions: [], execute: async () => { throw new SafetyError('auditoria indisponível'); } };
  await assert.rejects(runTask({ prompt: 'teste', tools, onText: () => {}, request: async () => {
    requests++; return { message: { role: 'assistant', content: null, tool_calls: [{ id: 'one', type: 'function', function: { name: 'example', arguments: '{}' } }] } };
  } }), SafetyError);
  assert.equal(requests, 1);
});
