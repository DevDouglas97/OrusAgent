import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { assertNotRoot } from '../src/config.mjs';
import { createRedactor, usableSecrets, MIN_SECRET_LENGTH } from '../src/runtime.mjs';
import { createStreamOutput } from '../src/stream-output.mjs';
import { buildCycleContext, OBSERVATION_METHOD } from '../src/cycle-context.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const directives = rel => read(rel).split('\n').filter(line => !line.startsWith('#')).join('\n');

test('valores curtos de ambiente não são tratados como segredo; valores longos continuam redigidos', () => {
  assert.equal(MIN_SECRET_LENGTH, 8);
  assert.deepEqual(usableSecrets(['1', '12', 'curto', 'segredo-longo-123', 'segredo-longo-123', 7, null]), ['segredo-longo-123']);
  const redact = createRedactor(['1', '12', 'segredo-longo-123']);
  assert.equal(redact('Orus 0.2.13 sessão 12'), 'Orus 0.2.13 sessão 12');
  assert.equal(redact('chave segredo-longo-123 aqui'), 'chave [REDACTED] aqui');
});

test('saída em streaming também ignora valores curtos', () => {
  const out = [];
  const stream = createStreamOutput({ secretValues: ['1', 'segredo-longo-123'], onText: text => out.push(text) });
  const push = stream.push ?? stream.write ?? stream.add;
  assert.equal(typeof push, 'function');
  push.call(stream, 'versão 0.2.13 e segredo-longo-123 fim ');
  (stream.finish ?? stream.end ?? (() => {})).call(stream);
  const text = out.join('');
  assert.ok(text.includes('0.2.13'), text);
  assert.ok(!text.includes('segredo-longo-123'), text);
});

test('assertNotRoot recusa uid 0 e aceita usuário comum ou desconhecido', () => {
  assert.throws(() => assertNotRoot(0), /root/);
  assert.doesNotThrow(() => assertNotRoot(1000));
  assert.doesNotThrow(() => assertNotRoot(undefined));
});

test('bin aplica a recusa de root antes de criar o runtime', () => {
  const bin = read('bin/orus.mjs');
  const guard = bin.indexOf('assertNotRoot(process.getuid?.())');
  const runtime = bin.indexOf('runtime = await createRuntime({ root, secretValues })');
  assert.ok(guard > 0 && runtime > guard);
});

test('contexto do ciclo traz a data UTC real e o método real de coleta', () => {
  const now = new Date('2026-10-21T19:15:13.000Z');
  const context = buildCycleContext({ execution: 3, state: { executions: 2 }, observation: { services: ['ssh.service'], observations: [], warnings: [] }, now, redact: x => x });
  assert.match(context, /Data\/hora UTC atual do host: 2026-10-21T19:15:13\.000Z/);
  assert.match(context, /nunca invente datas/);
  assert.ok(context.includes(OBSERVATION_METHOD));
  assert.match(context, /Execução: 3\./);
  assert.match(context, /Observação restrita/);
  assert.doesNotMatch(context, /prioridade ≤ warning/);
});

test('contexto do ciclo sem observação (modo --auto) mantém a data e omite coleta', () => {
  const context = buildCycleContext({ execution: 1, state: null, now: new Date('2026-01-02T03:04:05.000Z') });
  assert.match(context, /2026-01-02T03:04:05\.000Z/);
  assert.doesNotMatch(context, /Observação restrita/);
});

test('contexto do ciclo trunca observação grande e aplica redação', () => {
  const big = { services: [], observations: [{ output: 'x'.repeat(200) + ' segredo-longo-123' }], warnings: [] };
  const redact = createRedactor(['segredo-longo-123']);
  const context = buildCycleContext({ execution: 1, state: {}, observation: big, redact, observationLimit: 100 });
  assert.match(context, /observação truncada em 100 caracteres/);
  assert.ok(!context.includes('segredo-longo-123'));
});

test('units: observação sem --auto, melhorias com --auto, caminhos literais e endurecimento', () => {
  const obs = directives('deploy/orus-observa.service');
  const mel = directives('deploy/orus-melhorias.service');
  assert.match(obs, /ExecStart=.*--read-only/);
  assert.doesNotMatch(obs, /--auto/);
  assert.match(mel, /ExecStart=.*--auto/);
  assert.doesNotMatch(mel, /--read-only/);
  for (const unit of [obs, mel]) {
    assert.match(unit, /^User=orus$/m);
    assert.doesNotMatch(unit, /User=root/);
    assert.doesNotMatch(unit, /\$\{/);
    assert.match(unit, /^ExecStart=\/usr\/bin\/node /m);
    for (const directive of ['NoNewPrivileges=yes', 'ProtectSystem=strict', 'MemoryMax=', 'RestrictAddressFamilies=']) assert.ok(unit.includes(directive), `falta ${directive}`);
  }
  assert.ok(!fs.existsSync(path.join(ROOT, 'deploy/orus.service')), 'unit antiga misturava observação e --auto');
});

test('ambiente de exemplo não traz valores preenchidos nem variáveis antigas', () => {
  const env = read('deploy/orus.env.exemplo');
  for (const key of ['ORUS_API_KEY', 'ORUS_MODEL']) assert.match(env, new RegExp(`^${key}=$`, 'm'));
  assert.doesNotMatch(env, /ORUS_PROJECT|ORUS_TASK_FILE/);
});

test('instalar.sh tem sintaxe POSIX válida', () => {
  const r = spawnSync('sh', ['-n', path.join(ROOT, 'deploy/instalar.sh')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('doctor informa usuário e executável Node sem exigir API', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/orus.mjs'), '--doctor'], { cwd: ROOT, encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.match(r.stdout, /Usuário \(uid\): /);
  assert.match(r.stdout, /Executável Node: /);
  assert.match(r.stdout, /Orus 0\.2\.\d+/);
});
