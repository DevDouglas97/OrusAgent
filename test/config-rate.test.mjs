import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from '../src/config.mjs';
import { createRateLimiter } from '../src/rate-limit.mjs';

test('--auto exige --project fornecido na CLI, não apenas variável ou cwd', () => {
  assert.throws(() => parseArgs(['--auto'], { ORUS_PROJECT: '/tmp' }), /--project explícito/);
  assert.equal(parseArgs(['--auto', '--project', '/tmp']).auto, true);
  const manual = parseArgs([], { ORUS_AUTO: 'true', ORUS_PROJECT: '/tmp' }, '/example');
  assert.equal(manual.auto, false); assert.equal(manual.project, '/example');
});
test('intervalo mínimo de 300 e arquivo de tarefa são obrigatórios juntos', () => {
  for (const value of ['0', '299', '-1', 'foo', '300.5', 'Infinity']) assert.throws(() => parseArgs(['--ciclo', value, '--tarefa-arquivo', 'task.txt']), /300/);
  assert.throws(() => parseArgs(['--ciclo', '300']), /tarefa-arquivo/);
  assert.throws(() => parseArgs(['--tarefa-arquivo', 'task.txt']), /--ciclo/);
  assert.equal(parseArgs(['--ciclo', '900', '--tarefa-arquivo', 'task.txt']).ciclo, 900);
});
test('read-only permanece ativo mesmo com --auto e opções desconhecidas são recusadas', () => {
  const config = parseArgs(['--auto', '--project', '/tmp', '--read-only']);
  assert.equal(config.readOnly, true);
  assert.throws(() => parseArgs(['--toString']), /desconhecida/);
});
test('limitador espaça requisições e verifica parada antes e depois de esperar', async () => {
  let time = 0, checks = 0; const delays = [];
  const limit = createRateLimiter({ now: () => time, wait: async delay => { delays.push(delay); time += delay; }, checkStop: async () => { checks++; } });
  await limit(); await limit(); await limit();
  assert.deepEqual(delays, [1600, 1600]); assert.equal(checks, 6);
});
