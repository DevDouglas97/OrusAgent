import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createDevTools, definitions, pythonTestModule } from '../src/dev-tools.mjs';
import { createTools } from '../src/tools.mjs';
import { createProcessRunner } from '../src/process.mjs';

const hasPython = spawnSync('python3', ['--version']).status === 0;
const needPython = { skip: hasPython ? false : 'python3 não está instalado neste ambiente' };

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-py-'));
  const calls = [];
  const resolveSafe = async rel => {
    if (path.isAbsolute(rel)) throw new Error('caminhos absolutos não são aceitos');
    const full = path.resolve(root, rel);
    if (full !== root && !full.startsWith(root + path.sep)) throw new Error('travessia de caminho rejeitada');
    return full;
  };
  const read = p => fs.readFile(p);
  const runProcess = (program, args, opts) => new Promise(resolve => {
    calls.push({ program, args, opts });
    const child = spawn(program, args, { cwd: root, env: { PATH: process.env.PATH, HOME: root } });
    let output = '';
    child.stdout.on('data', d => output += d);
    child.stderr.on('data', d => output += d);
    child.on('error', error => resolve({ code: null, signal: null, error: error.message, timedOut: false, output, truncated: false }));
    child.on('close', (code, signal) => resolve({ code, signal, timedOut: false, output: output.slice(0, opts.maxOutput), truncated: false }));
  });
  return { root, calls, resolveSafe, read, runProcess, cleanup: () => fs.rm(root, { recursive: true, force: true }) };
}
const exists = p => fs.stat(p).then(() => true, () => false);

test('pythonTestModule converte caminhos válidos e rejeita nomes perigosos', () => {
  assert.equal(pythonTestModule('test_soma.py'), 'test_soma');
  assert.equal(pythonTestModule('soma_test.py'), 'soma_test');
  assert.equal(pythonTestModule('tests/test_soma.py'), 'tests.test_soma');
  assert.equal(pythonTestModule('pkg/sub/test_a1.py'), 'pkg.sub.test_a1');
  for (const bad of ['', '-k', '--help', 'test-soma.py', 'tests/../test_a.py', './test_a.py', '/abs/test_a.py', 'tests//test_a.py', 'my-dir/test_a.py', 'test_a.PY', 'soma.py', 'test_.py', 'tests/test_a.py ', 'a b/test_a.py', 'test_ç.py', 'test_a.py\0', 'x'.repeat(401) + '/test_a.py']) assert.equal(pythonTestModule(bad), null, JSON.stringify(bad));
  assert.equal(pythonTestModule(42), null);
});

test('as definições continuam sendo três e citam Python', () => {
  assert.equal(definitions.length, 3);
  const text = JSON.stringify(definitions);
  assert.match(text, /Python/); assert.match(text, /unittest/); assert.match(text, /\.py/);
});

test('check_syntax aceita Python válido sem executar nem gravar bytecode', needPython, async t => {
  const f = await fixture(); t.after(f.cleanup);
  await fs.writeFile(path.join(f.root, 'ok.py'), "open('marker', 'w').write('ran')\ndef f(x):\n    return x + 1\n");
  const tools = createDevTools({ ...f, root: f.root, approve: async msg => { assert.match(msg, /Python 3/); assert.match(msg, /não executa/); return true; } });
  const result = await tools.execute('check_syntax', { path: 'ok.py' });
  assert.equal(result.ok, true); assert.equal(result.status, 'sintaxe_valida'); assert.match(result.note, /Python/);
  assert.equal(await exists(path.join(f.root, 'marker')), false);
  assert.equal(await exists(path.join(f.root, '__pycache__')), false);
  assert.equal(f.calls[0].program, 'python3'); assert.deepEqual(f.calls[0].args.slice(0, 3), ['-I', '-B', '-c']);
});

test('check_syntax encontra erros de sintaxe Python, inclusive os de compilação', needPython, async t => {
  const f = await fixture(); t.after(f.cleanup);
  await fs.writeFile(path.join(f.root, 'bad.py'), 'def f(:\n    pass\n');
  await fs.writeFile(path.join(f.root, 'ret.py'), 'return 1\n');
  await fs.writeFile(path.join(f.root, 'indent.py'), 'if True:\npass\n');
  const tools = createDevTools({ ...f, root: f.root, approve: async () => true });
  for (const name of ['bad.py', 'ret.py', 'indent.py']) {
    const r = await tools.execute('check_syntax', { path: name });
    assert.equal(r.ok, false, name); assert.equal(r.status, 'erro_de_sintaxe', name); assert.match(r.output, /Error/, name); assert.match(r.output, /linha \d+/, name);
  }
});

test('check_syntax Python respeita negação, somente leitura, links e travessia', needPython, async t => {
  const f = await fixture(); t.after(f.cleanup);
  await fs.writeFile(path.join(f.root, 'a.py'), 'x = 1\n'); await fs.symlink(path.join(f.root, 'a.py'), path.join(f.root, 'link.py'));
  assert.match((await createDevTools({ ...f, root: f.root, approve: async () => false }).execute('check_syntax', { path: 'a.py' })).error, /não foi aprovada/);
  assert.match((await createDevTools({ ...f, root: f.root, readOnly: true, approve: async () => true }).execute('check_syntax', { path: 'a.py' })).error, /somente leitura/);
  const tools = createDevTools({ ...f, root: f.root, approve: async () => true });
  assert.match((await tools.execute('check_syntax', { path: 'link.py' })).error, /arquivo regular/);
  assert.match((await tools.execute('check_syntax', { path: '../x.py' })).error, /Não foi possível ler/);
  assert.match((await tools.execute('check_syntax', { path: 'a.txt' })).error, /\.py/);
  assert.equal(f.calls.length, 0);
});

test('check_syntax cancela se o arquivo Python mudar durante a aprovação', needPython, async t => {
  const f = await fixture(); t.after(f.cleanup);
  const file = path.join(f.root, 'm.py'); await fs.writeFile(file, 'x = 1\n');
  const tools = createDevTools({ ...f, root: f.root, approve: async () => { await fs.writeFile(file, 'x = 2\n'); return true; } });
  assert.match((await tools.execute('check_syntax', { path: 'm.py' })).error, /mudou após a aprovação/); assert.equal(f.calls.length, 0);
});

test('run_tests executa unittest, importa módulos do projeto e não grava bytecode', needPython, async t => {
  const f = await fixture(); t.after(f.cleanup);
  await fs.mkdir(path.join(f.root, 'tests'));
  await fs.writeFile(path.join(f.root, 'soma.py'), 'def soma(a, b):\n    return a + b\n');
  await fs.writeFile(path.join(f.root, 'tests', 'test_soma.py'), 'import unittest\nfrom soma import soma\n\nclass T(unittest.TestCase):\n    def test_soma(self):\n        self.assertEqual(soma(2, 3), 5)\n');
  const denied = createDevTools({ ...f, root: f.root, approve: async msg => { assert.match(msg, /ALTO RISCO/); assert.match(msg, /python3 -m unittest/); assert.match(msg, /test_soma\.py/); return false; } });
  assert.match((await denied.execute('run_tests', { paths: ['tests/test_soma.py'] })).error, /não foi aprovada/); assert.equal(f.calls.length, 0);
  const tools = createDevTools({ ...f, root: f.root, approve: async () => true });
  const r = await tools.execute('run_tests', { paths: ['tests/test_soma.py'] });
  assert.equal(r.status, 'aprovado', r.output); assert.equal(r.ok, true); assert.match(r.output, /test_soma/);
  assert.deepEqual(f.calls[0].args, ['-B', '-m', 'unittest', '-v', 'tests.test_soma']); assert.equal(f.calls[0].program, 'python3');
  assert.equal(await exists(path.join(f.root, '__pycache__')), false); assert.equal(await exists(path.join(f.root, 'tests', '__pycache__')), false);
});

test('run_tests Python reporta falha real, e arquivo sem testes não conta como aprovado', needPython, async t => {
  const f = await fixture(); t.after(f.cleanup);
  await fs.writeFile(path.join(f.root, 'test_fail.py'), 'import unittest\nclass T(unittest.TestCase):\n    def test_x(self):\n        self.assertEqual(1, 2)\n');
  await fs.writeFile(path.join(f.root, 'test_empty.py'), 'x = 1\n');
  const tools = createDevTools({ ...f, root: f.root, approve: async () => true });
  const failed = await tools.execute('run_tests', { paths: ['test_fail.py'] });
  assert.equal(failed.ok, false); assert.equal(failed.status, 'falhou'); assert.notEqual(failed.code, 0);
  const empty = await tools.execute('run_tests', { paths: ['test_empty.py'] });
  assert.equal(empty.ok, false); assert.equal(empty.status, 'falhou');
});

test('run_tests Python: "Ran 0 tests" com código 0 (Python < 3.12) também é falha', async t => {
  const f = await fixture(); t.after(f.cleanup);
  await fs.writeFile(path.join(f.root, 'test_a.py'), 'x = 1\n');
  const runProcess = async () => ({ code: 0, signal: null, timedOut: false, output: '\n----------------------------------------------------------------------\nRan 0 tests in 0.000s\n\nNO TESTS RAN\n', truncated: false });
  const r = await createDevTools({ ...f, root: f.root, runProcess, approve: async () => true }).execute('run_tests', { paths: ['test_a.py'] });
  assert.equal(r.ok, false); assert.equal(r.status, 'falhou'); assert.match(r.note, /Nenhum teste/);
  const okRun = async () => ({ code: 0, signal: null, timedOut: false, output: 'Ran 1 test in 0.001s\n\nOK\n', truncated: false });
  const good = await createDevTools({ ...f, root: f.root, runProcess: okRun, approve: async () => true }).execute('run_tests', { paths: ['test_a.py'] });
  assert.equal(good.ok, true); assert.equal(good.status, 'aprovado');
});

test('run_tests rejeita mistura de linguagens, nomes inválidos e repetidos sem iniciar processo', async t => {
  const f = await fixture(); t.after(f.cleanup);
  await fs.writeFile(path.join(f.root, 'a.test.mjs'), 'x'); await fs.writeFile(path.join(f.root, 'test_a.py'), 'x');
  const tools = createDevTools({ ...f, root: f.root, approve: async () => true });
  assert.match((await tools.execute('run_tests', { paths: ['a.test.mjs', 'test_a.py'] })).error, /Não misture/);
  for (const bad of [['-k'], ['test-a.py'], ['soma.py'], ['tests/../test_a.py'], ['--help'], ['dir-x/test_a.py'], [42]]) assert.match((await tools.execute('run_tests', { paths: bad })).error, /caminhos explícitos/, JSON.stringify(bad));
  assert.match((await tools.execute('run_tests', { paths: ['test_a.py', 'test_a.py'] })).error, /repetidos/);
  assert.match((await tools.execute('run_tests', { paths: Array.from({ length: 21 }, (_, i) => `test_${i}.py`) })).error, /1 a 20/);
  assert.equal(f.calls.length, 0);
});

test('run_tests Python respeita somente leitura e mudança durante a aprovação', async t => {
  const f = await fixture(); t.after(f.cleanup);
  const file = path.join(f.root, 'test_a.py'); await fs.writeFile(file, 'x = 1\n');
  assert.match((await createDevTools({ ...f, root: f.root, readOnly: true, approve: async () => true }).execute('run_tests', { paths: ['test_a.py'] })).error, /somente leitura/);
  const tools = createDevTools({ ...f, root: f.root, approve: async () => { await fs.writeFile(file, 'x = 2\n'); return true; } });
  assert.match((await tools.execute('run_tests', { paths: ['test_a.py'] })).error, /mudou após a aprovação/); assert.equal(f.calls.length, 0);
});

test('sem python3 no PATH o resultado é explícito e nunca aparece como aprovado', async t => {
  const f = await fixture(); t.after(f.cleanup);
  await fs.writeFile(path.join(f.root, 'a.py'), 'x = 1\n'); await fs.writeFile(path.join(f.root, 'test_a.py'), 'x = 1\n');
  const runProcess = async () => ({ code: null, signal: null, error: 'spawn python3 ENOENT', timedOut: false, output: '', truncated: false });
  const tools = createDevTools({ ...f, root: f.root, runProcess, approve: async () => true });
  const s = await tools.execute('check_syntax', { path: 'a.py' }); assert.equal(s.status, 'python_indisponivel'); assert.equal(s.ok, false);
  const r = await tools.execute('run_tests', { paths: ['test_a.py'] }); assert.equal(r.status, 'python_indisponivel'); assert.equal(r.ok, false);
});

test('executor de processos remove PYTHON* herdado e desliga o bytecode', needPython, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-py-env-')); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const saved = { PYTHONPATH: process.env.PYTHONPATH, PYTHONSTARTUP: process.env.PYTHONSTARTUP }; t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  process.env.PYTHONPATH = '/tmp/nao-deve-chegar'; process.env.PYTHONSTARTUP = '/tmp/nao-deve-chegar.py';
  const run = createProcessRunner(root);
  const r = await run('python3', ['-c', 'import os; print(sorted(k for k in os.environ if k.startswith("PYTHON")), os.environ.get("PYTHONDONTWRITEBYTECODE"))']);
  assert.equal(r.code, 0, r.output); assert.match(r.output, /\['PYTHONDONTWRITEBYTECODE'\] 1/);
});

test('integração real: createTools roda check_syntax e run_tests Python com aprovação e auditoria', needPython, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-py-int-')); t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'calc.py'), 'def dobro(x):\n    return x * 2\n');
  await fs.writeFile(path.join(root, 'test_calc.py'), 'import unittest\nfrom calc import dobro\n\nclass T(unittest.TestCase):\n    def test_dobro(self):\n        self.assertEqual(dobro(4), 8)\n');
  const audits = [], prompts = [];
  const tools = await createTools({ root, approve: async msg => { prompts.push(msg); return true; }, audit: async e => { audits.push(e); } });
  assert.deepEqual(tools.definitions.map(d => d.function.name).filter(n => ['check_syntax', 'run_tests'].includes(n)), ['check_syntax', 'run_tests']);
  const syntax = await tools.execute('check_syntax', { path: 'calc.py' }); assert.equal(syntax.status, 'sintaxe_valida');
  const tests = await tools.execute('run_tests', { paths: ['test_calc.py'] }); assert.equal(tests.status, 'aprovado', tests.output);
  assert.equal(prompts.length, 2); assert.deepEqual(audits.map(a => a.tool), ['check_syntax', 'run_tests']);
  assert.equal(await exists(path.join(root, '__pycache__')), false);
});

test('somente leitura esconde check_syntax e run_tests também para Python', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-py-ro-')); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const tools = await createTools({ root, readOnly: true });
  const names = tools.definitions.map(d => d.function.name);
  assert.equal(names.includes('check_syntax'), false); assert.equal(names.includes('run_tests'), false);
});
