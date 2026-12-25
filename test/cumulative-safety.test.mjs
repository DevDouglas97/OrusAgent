import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createTools } from '../src/tools.mjs';
import { createRuntime, SafetyError } from '../src/runtime.mjs';
const exec = promisify(execFile);
const CLI = fileURLToPath(new URL('../bin/orus.mjs', import.meta.url));
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-cumulative-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('check_syntax respeita aprovação manual/automática e audita a origem', async t => {
  const root = await fixture(t), rows = [];
  await fs.writeFile(path.join(root, 'app.mjs'), 'throw new Error("não executar este arquivo");\n');
  const automatic = await createTools({ root, approvalMode: 'automatic', approve: async () => true, audit: async row => rows.push(row) });
  assert.equal((await automatic.execute('check_syntax', { path: 'app.mjs' })).status, 'sintaxe_valida');
  const manual = await createTools({ root, approve: async () => false, audit: async row => rows.push(row) });
  assert.match((await manual.execute('check_syntax', { path: 'app.mjs' })).error, /não foi aprovada/);
  assert.deepEqual(rows.map(row => row.approval), ['automatic', 'denied']);
});

test('SafetyError do aprovador não é engolido pelas ferramentas de processo da 0.1.2', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'fixture.test.mjs'), "import fs from 'node:fs'; fs.writeFileSync('forbidden.txt', 'executado');\n");
  const critical = new SafetyError('falha crítica simulada');
  const tools = await createTools({ root, approve: async () => { throw critical; } });
  await assert.rejects(tools.execute('check_syntax', { path: 'fixture.test.mjs' }), error => error === critical);
  await assert.rejects(tools.execute('run_tests', { paths: ['fixture.test.mjs'] }), error => error === critical);
  await assert.rejects(fs.stat(path.join(root, 'forbidden.txt')), { code: 'ENOENT' });
});

test('aprovações de chamadas concorrentes não contaminam auditoria de leituras', async t => {
  const root = await fixture(t), rows = [];
  await fs.writeFile(path.join(root, 'read.txt'), 'somente leitura\n');
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const tools = await createTools({ root, approvalMode: 'automatic', approve: async () => { enter(); await gate; return true; }, audit: async row => rows.push(row) });
  const pending = tools.execute('write_file', { path: 'new.txt', content: 'novo' });
  try {
    await entered;
    await tools.execute('read_lines', { path: 'read.txt' });
  } finally { release(); }
  await pending;
  assert.deepEqual(rows.map(row => [row.tool, row.approval]), [['read_lines', 'not_required'], ['write_file', 'automatic']]);
});

test('logs resumem novas leituras sem persistir linhas, snippets, diff ou corpo de scripts', async t => {
  const root = await fixture(t);
  const body = 'CORPO_DE_CODIGO_NAO_PERSISTIR';
  const script = 'echo CORPO_DE_SCRIPT_NAO_PERSISTIR';
  await fs.writeFile(path.join(root, 'source.mjs'), `${body}\n`);
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture', scripts: { build: script } }));
  const runtime = await createRuntime({ root });
  const tools = await createTools({ root, readOnly: true, audit: runtime.log, checkStop: runtime.checkStop });
  const readResult = await tools.execute('read_lines', { path: 'source.mjs' });
  await tools.execute('search_text', { path: '.', query: 'CORPO_DE_CODIGO' });
  await tools.execute('preview_edit', { path: 'source.mjs', old_text: 'NAO_PERSISTIR', new_text: 'SUBSTITUIDO' });
  await tools.execute('project_info', {});
  const text = await fs.readFile(path.join(root, '.orus/logs/acoes.jsonl'), 'utf8');
  assert.equal(text.includes(body), false);
  assert.equal(text.includes(script), false);
  const rows = text.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows[0].result.returned_lines, readResult.lines.length);
  assert.equal(rows[1].result.match_count, 1);
  assert.ok(rows[2].result.diff_chars > 0);
  assert.deepEqual(rows[3].result.scriptNames, ['build']);
  assert.ok(rows.every(row => row.approval === 'not_required'));
});

test('catálogo offline extraído mantém 13/8 ferramentas e não cria estado operacional', async t => {
  const root = await fixture(t);
  const env = { ...process.env, ORUS_API_KEY: '', OPENAI_API_KEY: '', ORUS_MODEL: '', OPENAI_MODEL: '', ORUS_BASE_URL: 'https://example.com/v1' };
  for (const [readOnly, count] of [[false, 15], [true, 9]]) {
    const { stdout } = await exec(process.execPath, [CLI, '--project', root, '--tools', ...(readOnly ? ['--read-only'] : [])], { env, timeout: 5000 });
    assert.equal(JSON.parse(stdout).tools.length, count);
  }
  await exec(process.execPath, [CLI, '--about'], { cwd: root, env, timeout: 5000 });
  assert.deepEqual(await fs.readdir(root), []);
});
