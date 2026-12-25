import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
let devToolsModule;
try { devToolsModule = await import('../src/dev-tools.mjs'); }
catch { devToolsModule = await import('./dev-tools.mjs'); }
const { createDevTools, definitions } = devToolsModule;

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-dev-tools-'));
  const calls = [];
  const resolveSafe = async (rel) => {
    if (path.isAbsolute(rel)) throw new Error('caminhos absolutos não são aceitos');
    const full = path.resolve(root, rel);
    if (full !== root && !full.startsWith(root + path.sep)) throw new Error('travessia de caminho rejeitada');
    return full;
  };
  const read = (p) => fs.readFile(p);
  const runProcess = (program, args, opts) => new Promise((resolve) => {
    calls.push({ program, args, opts });
    const child = spawn(program, args, { cwd: root, env: { PATH: process.env.PATH, HOME: root, NODE_OPTIONS: undefined, NODE_PATH: undefined } });
    let output = '';
    child.stdout.on('data', d => output += d);
    child.stderr.on('data', d => output += d);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, opts.timeoutMs);
    child.on('error', error => { clearTimeout(timer); resolve({ code: null, signal: null, error: error.message, timedOut, output, truncated: false }); });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, timedOut, output: output.slice(0, opts.maxOutput), truncated: output.length > opts.maxOutput }); });
  });
  return { root, calls, resolveSafe, read, runProcess, cleanup: () => fs.rm(root, { recursive: true, force: true }) };
}

test('expõe exatamente três definições de função OpenAI', () => {
  assert.equal(definitions.length, 3);
  assert.deepEqual(definitions.map(d => d.function.name), ['project_info', 'check_syntax', 'run_tests']);
});

test('project_info lê metadados e indicadores sem iniciar processos', async (t) => {
  const f = await fixture(); t.after(f.cleanup);
  await fs.writeFile(path.join(f.root, 'package.json'), JSON.stringify({ name: 'sample', type: 'module', scripts: { test: 'node --test' }, dependencies: { a: '1' }, devDependencies: { b: '1', c: '1' } }));
  await fs.writeFile(path.join(f.root, 'README.md'), 'hello');
  const info = await createDevTools({ ...f, root: f.root, approve: async () => true }).execute('project_info');
  assert.equal(info.name, 'sample'); assert.equal(info.type, 'module'); assert.equal(info.scripts.test, 'node --test');
  assert.equal(Object.getPrototypeOf(info.scripts), null);
  assert.equal(info.dependencyCounts.dependencies, 1); assert.equal(info.dependencyCounts.devDependencies, 2);
  assert.deepEqual(info.indicatorFiles, ['README.md']); assert.equal(f.calls.length, 0);
});

test('metadados JSON malformados retornam erro informativo em português', async (t) => {
  const f = await fixture(); t.after(f.cleanup); await fs.writeFile(path.join(f.root, 'package.json'), '{bad');
  assert.match((await createDevTools({ ...f, root: f.root }).execute('project_info')).error, /JSON inválido/);
});

test('análise de sintaxe não executa fonte e negação impede processo', async (t) => {
  const f = await fixture(); t.after(f.cleanup);
  await fs.writeFile(path.join(f.root, 'evil.mjs'), "import fs from 'node:fs'; fs.writeFileSync('marker', 'ran');\n");
  const denied = createDevTools({ ...f, root: f.root, approve: async () => false });
  assert.match((await denied.execute('check_syntax', { path: 'evil.mjs' })).error, /não foi aprovada/); assert.equal(f.calls.length, 0);
  const allowed = createDevTools({ ...f, root: f.root, approve: async msg => { assert.match(msg, /não executa/); assert.match(msg, new RegExp(f.root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))); return true; } });
  const result = await allowed.execute('check_syntax', { path: 'evil.mjs' });
  assert.equal(result.ok, true); assert.equal(await fs.stat(path.join(f.root, 'marker')).then(() => true, () => false), false);
  assert.deepEqual(f.calls[0].args.slice(0, 1), ['--check']);
});

test('erros de sintaxe, travessia, links e modo somente leitura são rejeitados', async (t) => {
  const f = await fixture(); t.after(f.cleanup); await fs.writeFile(path.join(f.root, 'bad.js'), 'function ('); await fs.symlink(path.join(f.root, 'bad.js'), path.join(f.root, 'link.js'));
  const tools = createDevTools({ ...f, root: f.root, approve: async () => true });
  assert.equal((await tools.execute('check_syntax', { path: 'bad.js' })).status, 'erro_de_sintaxe');
  assert.match((await tools.execute('check_syntax', { path: '../outside.js' })).error, /Não foi possível ler/);
  assert.match((await tools.execute('check_syntax', { path: 'link.js' })).error, /arquivo regular/);
  assert.match((await createDevTools({ ...f, root: f.root, readOnly: true }).execute('check_syntax', { path: 'bad.js' })).error, /somente leitura/);
});

test('run_tests apresenta todos caminhos, exige aprovação e executa apenas os indicados', async (t) => {
  const f = await fixture(); t.after(f.cleanup);
  await fs.writeFile(path.join(f.root, 'one.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; test('ok',()=>assert.equal(1,1));");
  const denied = createDevTools({ ...f, root: f.root, approve: async msg => { assert.match(msg, /ALTO RISCO/); assert.match(msg, /código arbitrário, que não está isolado/); assert.match(msg, new RegExp(f.root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))); assert.match(msg, /one\.test\.mjs/); return false; } });
  assert.match((await denied.execute('run_tests', { paths: ['one.test.mjs'] })).error, /não foi aprovada/); assert.equal(f.calls.length, 0);
  const allowed = createDevTools({ ...f, root: f.root, approve: async () => true });
  const result = await allowed.execute('run_tests', { paths: ['one.test.mjs'] });
  assert.equal(result.status, 'aprovado'); assert.equal(f.calls[0].args[0], '--test'); assert.equal(f.calls[0].args.length, 3); assert.equal(f.calls[0].args[1], '--test-concurrency=1');
  assert.match((await allowed.execute('run_tests', { paths: ['.'] })).error, /caminhos explícitos/);
});

test('run_tests retorna falha real quando um teste falha', async (t) => {
  const f = await fixture(); t.after(f.cleanup);
  await fs.writeFile(path.join(f.root, 'failing.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; test('falha intencional',()=>assert.equal(1,2));");
  const result = await createDevTools({ ...f, root: f.root, approve: async () => true }).execute('run_tests', { paths: ['failing.test.mjs'] });
  assert.equal(result.ok, false); assert.equal(result.status, 'falhou'); assert.notEqual(result.code, 0);
});

test('cancela sem iniciar processo se arquivo mudar durante aprovação', async (t) => {
  const f = await fixture(); t.after(f.cleanup);
  const filename = path.join(f.root, 'change.test.mjs'); await fs.writeFile(filename, "import test from 'node:test'; test('original',()=>{});");
  const tools = createDevTools({ ...f, root: f.root, approve: async msg => { assert.match(msg, /change\.test\.mjs/); await fs.writeFile(filename, "import test from 'node:test'; test('alterado',()=>{});"); return true; } });
  const result = await tools.execute('run_tests', { paths: ['change.test.mjs'] });
  assert.match(result.error, /mudou após a aprovação/); assert.equal(f.calls.length, 0);
});
