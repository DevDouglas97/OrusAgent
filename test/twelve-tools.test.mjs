import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTools, definitions } from '../src/tools.mjs';
import { createRuntime, EmergencyStop, SafetyError } from '../src/runtime.mjs';

const NAMES = ['list_files', 'read_file', 'write_file', 'replace_text', 'run_command', 'find_files', 'search_text', 'read_lines', 'preview_edit', 'project_info', 'check_syntax', 'run_tests', 'question', 'preview_patch', 'apply_patch'];
const MUTATING = ['write_file', 'replace_text', 'run_command', 'check_syntax', 'run_tests', 'apply_patch'];

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-12tools-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
async function runtimeFor(root, secretValues = []) { return createRuntime({ root, secretValues }); }

// Keep the test dependency-free: all executions and fixtures are local temporary files.
test('catálogo contém exatamente 15 ferramentas e mantém os cinco schemas base', async () => {
  assert.deepEqual(definitions.map(d => d.function.name), NAMES);
  assert.equal(definitions.length, 15);
  const schemas = Object.fromEntries(definitions.map(d => [d.function.name, d]));
  const base = {
    list_files: { path: { type: 'string' } },
    read_file: { path: { type: 'string' } },
    write_file: { path: { type: 'string' }, content: { type: 'string' } },
    replace_text: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } },
    run_command: { command: { type: 'string' } },
  };
  for (const [name, properties] of Object.entries(base)) {
    assert.deepEqual(schemas[name].function.parameters, { type: 'object', properties, required: name === 'read_file' ? ['path'] : name === 'write_file' ? ['path', 'content'] : name === 'replace_text' ? ['path', 'old_text', 'new_text'] : name === 'run_command' ? ['command'] : [], additionalProperties: false });
  }
});

test('catálogo somente leitura conserva nove ferramentas, removendo as seis mutáveis', async t => {
  const root = await fixture(t);
  const tools = await createTools({ root, readOnly: true, approvalMode: 'automatic', approve: async () => true });
  assert.deepEqual(tools.definitions.map(d => d.function.name), NAMES.filter(n => !MUTATING.includes(n)));
  assert.equal(tools.definitions.length, 9);
  for (const name of MUTATING) await assert.rejects(tools.execute(name, name === 'run_tests' ? { paths: ['x.test.mjs'] } : name === 'check_syntax' ? { path: 'x.mjs' } : name === 'run_command' ? { command: 'true' } : { path: 'x', content: 'x', old_text: 'x', new_text: 'y' }), /somente leitura/i);
});

test('automatic approval executa apenas testes indicados e registra args/result/aprovação', async t => {
  const root = await fixture(t), audit = [];
  await fs.writeFile(path.join(root, 'pass.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; test('fixture passa',()=>assert.equal(2,2));\n");
  await fs.writeFile(path.join(root, 'fail.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; test('fixture falha',()=>assert.equal(2,3));\n");
  const rt = await runtimeFor(root);
  const tools = await createTools({ root, approvalMode: 'automatic', approve: async () => true, audit: async row => audit.push(row), checkStop: rt.checkStop });
  const args = { paths: ['pass.test.mjs'] };
  const pass = await tools.execute('run_tests', args);
  assert.equal(pass.status, 'aprovado'); assert.equal(pass.ok, true);
  const fail = await tools.execute('run_tests', { paths: ['fail.test.mjs'] });
  assert.equal(fail.status, 'falhou'); assert.equal(fail.ok, false);
  assert.equal(audit.length, 2);
  assert.deepEqual(audit[0].args, args); assert.deepEqual(audit[0].result, pass); assert.equal(audit[0].approval, 'automatic');
  assert.equal(audit[1].approval, 'automatic'); assert.deepEqual(audit[1].result, fail);
});

test('negação manual não inicia processo e a decisão fica auditada', async t => {
  const root = await fixture(t), audit = [];
  await fs.writeFile(path.join(root, 'safe.test.mjs'), "import test from 'node:test'; test('ok',()=>{});\n");
  const rt = await runtimeFor(root);
  const tools = await createTools({ root, approvalMode: 'manual', approve: async () => false, audit: async row => audit.push(row), checkStop: rt.checkStop });
  const result = await tools.execute('run_tests', { paths: ['safe.test.mjs'] });
  assert.ok(result.error); assert.match(result.error, /não foi aprovada/i);
  assert.equal(result.ok, undefined);
  assert.equal(audit.length, 1); assert.equal(audit[0].approval, 'denied');
});

test('PARAR criado durante aprovação interrompe antes de iniciar processo e propaga EmergencyStop', async t => {
  const root = await fixture(t), audit = [];
  await fs.writeFile(path.join(root, 'safe.test.mjs'), "import test from 'node:test'; test('ok',()=>{});\n");
  const rt = await runtimeFor(root);
  const tools = await createTools({ root, approvalMode: 'automatic', approve: async () => { await fs.writeFile(path.join(root, '.orus', 'PARAR'), 'stop'); return true; }, audit: async row => audit.push(row), checkStop: rt.checkStop });
  await assert.rejects(tools.execute('run_tests', { paths: ['safe.test.mjs'] }), e => e instanceof EmergencyStop);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].approval, 'automatic');
});

test('SafetyError lançado pelo aprovador propaga sem ser convertido em falso sucesso', async t => {
  const root = await fixture(t);
  const safety = new SafetyError('bloqueio do aprovador');
  const tools = await createTools({ root, approvalMode: 'manual', approve: async () => { throw safety; }, audit: async () => {}, checkStop: async () => {} });
  await assert.rejects(tools.execute('write_file', { path: 'new.txt', content: 'x' }), e => e === safety);
  await assert.rejects(fs.stat(path.join(root, 'new.txt')), { code: 'ENOENT' });
});

test('ferramentas novas são somente prévia/leitura, auditam not_required e não alteram o projeto', async t => {
  const root = await fixture(t), audit = [];
  await fs.writeFile(path.join(root, 'note.txt'), 'antes\nlinha2\n');
  const original = await fs.readFile(path.join(root, 'note.txt'), 'utf8');
  const rt = await runtimeFor(root);
  const tools = await createTools({ root, audit: async row => audit.push(row), checkStop: rt.checkStop, approve: async () => { throw new Error('não deveria solicitar aprovação'); } });
  const preview = await tools.execute('preview_edit', { path: 'note.txt', old_text: 'antes', new_text: 'depois' });
  assert.equal(preview.changed, false);
  const lines = await tools.execute('read_lines', { path: 'note.txt', start_line: 1, end_line: 2 });
  assert.equal(lines.lines[0].text, 'antes');
  assert.equal(await fs.readFile(path.join(root, 'note.txt'), 'utf8'), original);
  assert.equal(audit.length, 2); assert.deepEqual(audit.map(r => r.approval), ['not_required', 'not_required']);
});

test('prévia/read_lines podem revelar segredo ao chamador, mas log persistente o redige ou omite', async t => {
  const root = await fixture(t), secret = 'fixture-secret-value-8f21';
  await fs.writeFile(path.join(root, 'secret.txt'), `credencial ${secret}\n`);
  const rt = await runtimeFor(root, [secret]);
  const audit = row => rt.log(row);
  const tools = await createTools({ root, audit, checkStop: rt.checkStop });
  const lines = await tools.execute('read_lines', { path: 'secret.txt' });
  assert.match(lines.lines[0].text, new RegExp(secret));
  const preview = await tools.execute('preview_edit', { path: 'secret.txt', old_text: secret, new_text: 'redacted-replacement' });
  assert.match(preview.diff, new RegExp(secret));
  const persisted = await fs.readFile(path.join(root, '.orus', 'logs', 'acoes.jsonl'), 'utf8');
  assert.equal(persisted.includes(secret), false);
  assert.equal(await fs.readFile(path.join(root, 'secret.txt'), 'utf8'), `credencial ${secret}\n`);
});
