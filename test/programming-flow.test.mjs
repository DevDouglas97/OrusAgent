import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createTools, definitions } from '../src/tools.mjs';
import { createProcessRunner } from '../src/process.mjs';
import { runTask, SYSTEM } from '../src/agent.mjs';
import { VERSION } from '../src/identity.mjs';
const exec = promisify(execFile);
const cli = new URL('../bin/orus.mjs', import.meta.url).pathname;
const hasDevTools = definitions.some(d => d.function.name === 'run_tests');
async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-flow-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, tools: await createTools({ root, ...options }) };
}

test('identidade e catálogo offline coerentes com versão e modo', async () => {
  const env = { ...process.env, ORUS_API_KEY: '', OPENAI_API_KEY: '', ORUS_MODEL: '', OPENAI_MODEL: '' };
  const about = await exec(process.execPath, [cli, '--about'], { env });
  assert.match(about.stdout, /agente especializado em programação/);
  assert.match(about.stdout, /Não é assistente geral/);
  assert.match(SYSTEM, /exclusivamente desenvolvimento de software/);
  for (const readOnly of [false, true]) {
    const { stdout } = await exec(process.execPath, [cli, '--tools', ...(readOnly ? ['--read-only'] : [])], { env });
    const data = JSON.parse(stdout);
    assert.equal(data.version, VERSION);
    assert.equal(data.tools.length, readOnly ? 9 : 15);
  }
});

test('busca em subpasta usa caminhos relativos ao projeto, inclusive Unicode', async t => {
  const { root, tools } = await fixture(t, { readOnly: true });
  await fs.mkdir(path.join(root, 'src'));
  await fs.writeFile(path.join(root, 'src', 'ação.mjs'), 'export const saudação = "Olá";');
  const found = await tools.execute('find_files', { path: 'src', pattern: 'ação' });
  assert.deepEqual(found.results, ['src/ação.mjs']);
  const result = await tools.execute('search_text', { path: 'src', query: 'OLÁ' });
  assert.equal(result.results[0].path, 'src/ação.mjs');
  assert.match((await tools.execute('read_lines', { path: result.results[0].path })).lines[0].text, /saudação/);
});

test('busca literal não interpreta regex nem segue symlinks e arquivos de segredos', async t => {
  const { root, tools } = await fixture(t, { readOnly: true });
  await fs.writeFile(path.join(root, 'safe.txt'), 'literal a.*b\nnot axxxb');
  await fs.writeFile(path.join(root, '.env.local'), 'literal a.*b');
  await fs.symlink(path.join(root, 'safe.txt'), path.join(root, 'link.txt'));
  const result = await tools.execute('search_text', { query: 'a.*b' });
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].line, 1);
  assert.equal(result.results[0].path, 'safe.txt');
  await assert.rejects(tools.execute('search_text', { query: 'x', path: '../' }));
});

test('prévia usa proteções reais e não pede aprovação nem escreve', async t => {
  let approvals = 0;
  const { root, tools } = await fixture(t, { readOnly: true, approve: async () => { approvals++; return true; } });
  await fs.writeFile(path.join(root, 'app.mjs'), 'export const x = 1;\n');
  const preview = await tools.execute('preview_edit', { path: 'app.mjs', old_text: '= 1', new_text: '= 2' });
  assert.equal(preview.changed, false);
  assert.match(preview.diff, /\+export const x = 2/);
  assert.equal(approvals, 0);
  assert.equal(await fs.readFile(path.join(root, 'app.mjs'), 'utf8'), 'export const x = 1;\n');
  await assert.rejects(tools.execute('preview_edit', { path: 'app.mjs', old_text: '= 1', new_text: 'x'.repeat(131072) }));
  await assert.rejects(tools.execute('preview_edit', { path: '.env', old_text: 'x', new_text: 'y' }));
});

test('alteração durante confirmação cancela sobrescrita e preserva edição externa', async t => {
  const { root } = await fixture(t);
  const file = path.join(root, 'a.txt');
  await fs.writeFile(file, 'original');
  const tools = await createTools({ root, approve: async () => { await fs.writeFile(file, 'edição externa'); return true; } });
  await assert.rejects(tools.execute('write_file', { path: 'a.txt', content: 'novo' }), /mudou durante a confirmação/);
  assert.equal(await fs.readFile(file, 'utf8'), 'edição externa');
});

test('arquivo criado durante confirmação de criação também é preservado', async t => {
  const { root } = await fixture(t);
  const tools = await createTools({ root, approve: async () => { await fs.writeFile(path.join(root, 'new.txt'), 'externo'); return true; } });
  await assert.rejects(tools.execute('write_file', { path: 'new.txt', content: 'proposto' }), /mudou/);
  assert.equal(await fs.readFile(path.join(root, 'new.txt'), 'utf8'), 'externo');
});

test('hard links são bloqueados nas leituras e edições dedicadas', async t => {
  const { root, tools } = await fixture(t, { approve: async () => true });
  await fs.writeFile(path.join(root, 'a'), 'not secret');
  await fs.link(path.join(root, 'a'), path.join(root, 'b'));
  await assert.rejects(tools.execute('read_file', { path: 'b' }), /hard links/);
  await assert.rejects(tools.execute('write_file', { path: 'a', content: 'other' }), /hard links/);
});

test('profundidade e contagem de entradas sinalizam truncamento', async t => {
  const { root, tools } = await fixture(t);
  let dir = root;
  for (let i = 0; i < 14; i++) { dir = path.join(dir, 'd'); await fs.mkdir(dir); }
  await fs.writeFile(path.join(dir, 'deep.txt'), 'too deep');
  const result = await tools.execute('find_files', {});
  assert.equal(result.truncated, true);
  assert.deepEqual(result.results, []);
  await fs.mkdir(path.join(root, 'many'));
  await Promise.all(Array.from({ length: 2005 }, (_, i) => fs.writeFile(path.join(root, 'many', `${i}.txt`), 'x')));
  const limited = await tools.execute('find_files', { path: 'many', pattern: 'never-match' });
  assert.equal(limited.scanned, 2000);
  assert.equal(limited.truncated, true);
});

test('busca limita o volume de conteúdo e informa resultado parcial', async t => {
  const { root, tools } = await fixture(t);
  await Promise.all(Array.from({ length: 35 }, (_, i) => fs.writeFile(path.join(root, `${i}.txt`), 'x'.repeat(128 * 1024))));
  const result = await tools.execute('search_text', { query: 'not-found' });
  assert.equal(result.truncated, true);
  assert.ok(result.bytes_examined <= 4 * 1024 * 1024);
});

test('processos têm timeout e sinalizam truncamento de saída', async t => {
  const { root } = await fixture(t);
  const run = createProcessRunner(root);
  const big = await run(process.execPath, ['-e', 'console.log("x".repeat(1000))'], { maxOutput: 100 });
  assert.equal(big.code, 0); assert.equal(big.output.length, 100); assert.equal(big.truncated, true);
  const slow = await run(process.execPath, ['-e', 'setTimeout(()=>{},10000)'], { timeoutMs: 80 });
  assert.equal(slow.timedOut, true); assert.equal(slow.code, null);
});

test('processo não herda NODE_OPTIONS nem chave de API', async t => {
  const { root } = await fixture(t);
  const oldOptions = process.env.NODE_OPTIONS, oldKey = process.env.ORUS_API_KEY;
  process.env.NODE_OPTIONS = '--require=/never-load-this-module';
  process.env.ORUS_API_KEY = 'test-only-fake';
  try {
    const result = await createProcessRunner(root)(process.execPath, ['-e', 'console.log(String([process.env.NODE_OPTIONS,process.env.ORUS_API_KEY].every(x=>x===undefined)))']);
    assert.equal(result.code, 0); assert.equal(result.output.trim(), 'true');
  } finally {
    if (oldOptions === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = oldOptions;
    if (oldKey === undefined) delete process.env.ORUS_API_KEY; else process.env.ORUS_API_KEY = oldKey;
  }
});

test('fluxo completo: localizar, revisar, corrigir e testar código com API simulada', async t => {
  const approvals = [];
  const { root, tools } = await fixture(t, { approve: async text => { approvals.push(text); return true; } });
  await fs.mkdir(path.join(root, 'src'));
  await fs.mkdir(path.join(root, 'test'));
  await fs.writeFile(path.join(root, 'src/soma.mjs'), 'export function soma(a, b) { return a - b; }\n');
  await fs.writeFile(path.join(root, 'test/soma.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; import { soma } from '../src/soma.mjs'; test('soma',()=>assert.equal(soma(2,3),5));");
  const tasks = [
    ['search_text', { path: 'src', query: 'function soma' }],
    ['preview_edit', { path: 'src/soma.mjs', old_text: 'a - b', new_text: 'a + b' }],
    ['replace_text', { path: 'src/soma.mjs', old_text: 'a - b', new_text: 'a + b' }],
    ...(hasDevTools ? [['check_syntax', { path: 'src/soma.mjs' }], ['run_tests', { paths: ['test/soma.test.mjs'] }]] : [['run_command', { command: `"${process.execPath}" --test test/soma.test.mjs` }]]),
  ];
  let index = 0;
  const answer = [];
  await runTask({ prompt: 'Corrija soma e teste.', tools, onText: text => answer.push(text), request: async messages => {
    if (index > 0) {
      const result = JSON.parse(messages.at(-1).content);
      assert.equal(result.error, undefined);
      if (index === tasks.length) assert.equal(hasDevTools ? result.ok : result.code === 0, true);
    }
    if (index === tasks.length) return { message: { role: 'assistant', content: 'Corrigido e testes aprovados no ambiente de teste.' } };
    const [name, args] = tasks[index++];
    return { message: { role: 'assistant', content: null, tool_calls: [{ id: `call-${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } };
  } });
  assert.match(answer[0], /Corrigido/);
  assert.equal(approvals.length, hasDevTools ? 3 : 2);
  assert.match(await fs.readFile(path.join(root, 'src/soma.mjs'), 'utf8'), /a \+ b/);
});
