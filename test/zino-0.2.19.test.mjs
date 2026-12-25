import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProcessRunner, childEnv } from '../src/process.mjs';
import { createTools, pruneBackups } from '../src/tools.mjs';
import { parseArgs } from '../src/config.mjs';

async function fixture(t, files = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-0219-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const [n, c] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(root, n)), { recursive: true }); await fs.writeFile(path.join(root, n), c); }
  return root;
}

test('ambiente filho por allowlist: sondas não vazam, PATH fica', async t => {
  const root = await fixture(t);
  process.env.SSH_AUTH_SOCK = '/tmp/sonda'; process.env.DATABASE_URL = 'postgres://sonda';
  t.after(() => { delete process.env.SSH_AUTH_SOCK; delete process.env.DATABASE_URL; });
  assert.equal(childEnv().SSH_AUTH_SOCK, undefined);
  const run = createProcessRunner(root);
  const result = await run(process.execPath, ['-e', 'console.log([process.env.SSH_AUTH_SOCK, process.env.DATABASE_URL, Boolean(process.env.PATH)].join("|"))']);
  assert.match(result.output, /^\|\|true/);
});

test('semáforo serializa subprocessos e flood de saída é limitado', async t => {
  const root = await fixture(t);
  const run = createProcessRunner(root);
  const order = [];
  const slow = run(process.execPath, ['-e', 'setTimeout(()=>console.log("lento"),300)']).then(() => order.push('lento'));
  const fast = run(process.execPath, ['-e', 'console.log("rapido")']).then(() => order.push('rapido'));
  await Promise.all([slow, fast]);
  assert.deepEqual(order, ['lento', 'rapido']);
  const flood = await run(process.execPath, ['-e', 'process.stdout.write("x".repeat(5*1024*1024))'], { maxOutput: 4000 });
  assert.ok(flood.output.length <= 4000);
  assert.equal(flood.truncated, true);
});

test('abort mata o processo filho', async t => {
  const root = await fixture(t);
  const run = createProcessRunner(root);
  const controller = new AbortController();
  const started = Date.now();
  const promise = run(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], { signal: controller.signal, timeoutMs: 30000 });
  setTimeout(() => controller.abort(), 150);
  const result = await promise;
  assert.ok(Date.now() - started < 5000);
  assert.equal(result.aborted, true);
});

test('poda de backups respeita teto por arquivo e não segue symlink', async t => {
  const root = await fixture(t);
  const dir = path.join(root, 'backups'); await fs.mkdir(dir);
  for (let i = 0; i < 30; i++) await fs.writeFile(path.join(dir, `abc123-${1000 + i}-x.bak`), 'y'.repeat(100));
  const outside = path.join(root, 'fora.txt'); await fs.writeFile(outside, 'não apagar');
  await fs.symlink(outside, path.join(dir, 'link-1-x.bak'));
  const removed = await pruneBackups(dir, { perFile: 20 });
  assert.equal(removed, 10);
  assert.equal(await fs.readFile(outside, 'utf8'), 'não apagar');
  assert.equal((await fs.readdir(dir)).filter(n => n.endsWith('.bak')).length, 21);
});

test('CSS/HTML em read-only; JS continua bloqueado; denylist ampliada', async t => {
  const root = await fixture(t, { 'a.css': 'body { color: red; }\n', 'a.js': 'const x = 1;\n', '.git-credentials': 'segredo\n', 'terraform.tfstate': '{}\n' });
  const tools = await createTools({ root, readOnly: true, approve: async () => true, controlApprove: async () => true });
  assert.equal(tools.definitions.length, 9); // catálogo inalterado; CSS/HTML aceito na execução
  const css = await tools.execute('check_syntax', { path: 'a.css' });
  assert.equal(css.ok, true);
  const js = await tools.execute('check_syntax', { path: 'a.js' }).catch(e => ({ error: e.message }));
  assert.match(js.error ?? '', /somente leitura/);
  await assert.rejects(tools.execute('read_file', { path: '.git-credentials' }), /bloqueado|sensível/i);
  await assert.rejects(tools.execute('read_file', { path: 'terraform.tfstate' }), /bloqueado|sensível/i);
});

test('read_lines em arquivo grande sem carregar tudo; busca pula .venv', async t => {
  const big = Array.from({ length: 60000 }, (_, i) => `linha ${i + 1}`).join('\n') + '\n';
  const root = await fixture(t, { 'grande.txt': big, '.venv/lib.py': 'agulha\n', 'codigo.js': 'const agulha = 1;\n' });
  const tools = await createTools({ root, approve: async () => true, controlApprove: async () => true });
  const lines = await tools.execute('read_lines', { path: 'grande.txt', start_line: 10, end_line: 12 });
  assert.deepEqual(lines.lines.map(l => l.text), ['linha 10', 'linha 11', 'linha 12']);
  const found = await tools.execute('search_text', { query: 'agulha' });
  assert.deepEqual(found.results.map(r => r.path), ['codigo.js']);
});

test('--uma-vez exige --ciclo; units são oneshot com teto de heap', async () => {
  assert.throws(() => parseArgs(['--uma-vez']), /uma-vez exige --ciclo/);
  assert.equal(parseArgs(['--ciclo', '300', '--tarefa-arquivo', 't.txt', '--uma-vez']).umaVez, true);
  for (const name of ['orus-observa', 'orus-melhorias']) {
    const unit = await fs.readFile(new URL(`../deploy/${name}.service`, import.meta.url), 'utf8');
    assert.match(unit, /Type=oneshot/);
    assert.match(unit, /--max-old-space-size=(256|384)/);
    assert.match(unit, /--uma-vez/);
    const timer = await fs.readFile(new URL(`../deploy/${name}.timer`, import.meta.url), 'utf8');
    assert.match(timer, /OnUnitActiveSec=/);
  }
});
