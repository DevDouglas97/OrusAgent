import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTools } from '../src/tools.mjs';

async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-dev-integration-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, tools: await createTools({ root, ...options }) };
}

test('project_info integrado é leitura, não executa scripts e funciona sem package.json', async t => {
  const { root, tools } = await fixture(t, { readOnly: true });
  assert.equal((await tools.execute('project_info')).name, null);
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture', scripts: { postinstall: 'touch forbidden', test: 'touch forbidden' }, dependencies: { example: '1.0.0' } }));
  const info = await tools.execute('project_info');
  assert.equal(info.name, 'fixture');
  assert.equal(info.dependencyCounts.dependencies, 1);
  assert.match(info.scripts.test, /forbidden/);
  await assert.rejects(fs.stat(path.join(root, 'forbidden')), { code: 'ENOENT' });
});

test('check_syntax integrado analisa sem executar código nem imports', async t => {
  const approvals = [];
  const { root, tools } = await fixture(t, { approve: async text => { approvals.push(text); return true; } });
  await fs.writeFile(path.join(root, 'code.mjs'), "import fs from 'node:fs'; import './nonexistent-module.mjs'; fs.writeFileSync('marker','executed');");
  const result = await tools.execute('check_syntax', { path: 'code.mjs' });
  assert.equal(result.ok, true); assert.equal(result.code, 0);
  assert.equal(approvals.length, 1); assert.match(approvals[0], /code.mjs/);
  await assert.rejects(fs.stat(path.join(root, 'marker')), { code: 'ENOENT' });
  await fs.writeFile(path.join(root, 'bad.mjs'), 'export function (');
  const bad = await tools.execute('check_syntax', { path: 'bad.mjs' });
  assert.equal(bad.ok, false); assert.notEqual(bad.code, 0);
});

test('run_tests integrado distingue aprovação de teste, falha real e negação', async t => {
  const approvals = [];
  const { root, tools } = await fixture(t, { approve: async text => { approvals.push(text); return true; } });
  await fs.mkdir(path.join(root, 'test'));
  await fs.writeFile(path.join(root, 'test/pass.test.mjs'), "import test from 'node:test'; test('pass',()=>{});");
  await fs.writeFile(path.join(root, 'test/fail.test.mjs'), "import test from 'node:test'; test('fail',()=>{ throw new Error('failure intentional'); });");
  const pass = await tools.execute('run_tests', { paths: ['test/pass.test.mjs'] });
  assert.equal(pass.ok, true); assert.equal(pass.code, 0);
  const fail = await tools.execute('run_tests', { paths: ['test/fail.test.mjs'] });
  assert.equal(fail.ok, false); assert.notEqual(fail.code, 0); assert.equal(fail.status, 'falhou');
  assert.match(fail.output, /failure intentional/);
  assert.match(approvals[0], /test\/pass.test.mjs/);
  assert.match(approvals[1], /test\/fail.test.mjs/);
  const denied = await createTools({ root, approve: async () => false });
  const result = await denied.execute('run_tests', { paths: ['test/pass.test.mjs'] });
  assert.ok(result.error || result.cancelled);
});

test('read-only bloqueia sintaxe e testes antes de pedir aprovação', async t => {
  let approvals = 0;
  const { tools } = await fixture(t, { readOnly: true, approve: async () => { approvals++; return true; } });
  for (const [name, args] of [['check_syntax', { path: 'any.mjs' }], ['run_tests', { paths: ['any.test.mjs'] }]]) {
    await assert.rejects(tools.execute(name, args), /somente leitura/);
  }
  assert.equal(approvals, 0);
  assert.ok(tools.definitions.some(d => d.function.name === 'project_info'));
});

test('testes aceitam somente arquivos explícitos protegidos, de 1 a 20', async t => {
  let approvals = 0;
  const { root, tools } = await fixture(t, { approve: async () => { approvals++; return true; } });
  await fs.writeFile(path.join(root, 'a.test.mjs'), "import test from 'node:test'; test('a',()=>{});");
  await fs.symlink(path.join(root, 'a.test.mjs'), path.join(root, 'link.test.mjs'));
  for (const paths of [[], Array(21).fill('a.test.mjs'), ['.'], ['../outside.test.mjs'], ['link.test.mjs'], ['.env.test.mjs']]) {
    const result = await tools.execute('run_tests', { paths });
    assert.ok(result.error, JSON.stringify(paths));
  }
  assert.equal(approvals, 0);
  const result = await tools.execute('run_tests', { paths: Array(20).fill('a.test.mjs') });
  assert.equal(result.ok, true);
});

test('alteração de código durante aprovação cancela processo da ferramenta', async t => {
  const { root } = await fixture(t);
  await fs.writeFile(path.join(root, 'a.test.mjs'), "throw new Error('old');");
  const tools = await createTools({ root, approve: async () => {
    await fs.writeFile(path.join(root, 'a.test.mjs'), "import fs from 'node:fs'; fs.writeFileSync('marker','should not execute');"); return true;
  } });
  const result = await tools.execute('run_tests', { paths: ['a.test.mjs'] });
  assert.ok(result.error);
  await assert.rejects(fs.stat(path.join(root, 'marker')), { code: 'ENOENT' });
});
