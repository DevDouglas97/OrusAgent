import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCodingTools, definitions } from '../src/coding-tools.mjs';

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-coding-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  async function resolveSafe(input = '.') {
    if (typeof input !== 'string' || path.isAbsolute(input) || input.split(/[\\/]/).some(p => p === '..' || /^\.env/i.test(p) || p === '.git' || p === '.orus' || p === 'node_modules' || /\.(pem|key)$/i.test(p))) throw new Error('Caminho bloqueado ou sensível.');
    const abs = path.resolve(root, input);
    if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('Fora do projeto.');
    let cur = root;
    for (const part of path.relative(root, abs).split(path.sep).filter(Boolean)) {
      cur = path.join(cur, part);
      try { if ((await fs.lstat(cur)).isSymbolicLink()) throw new Error('symlink bloqueado'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    return abs;
  }
  async function read(file) {
    const b = await fs.readFile(file);
    if (b.length > 128 * 1024 || b.includes(0)) throw new Error('inválido');
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  }
  const tools = createCodingTools({ root, resolveSafe, read, write: async () => { throw new Error('write not allowed'); }, readOnly: false, approve: async () => true });
  return { root, tools };
}

test('exports four OpenAI definitions and literal recursive find/search results', async t => {
  const { root, tools } = await setup(t);
  assert.deepEqual(definitions.map(d => d.function.name), ['find_files', 'search_text', 'read_lines', 'preview_edit']);
  await fs.mkdir(path.join(root, 'src', 'deep'), { recursive: true });
  await fs.writeFile(path.join(root, 'src', 'deep', 'alpha.js'), 'zero\nGrüße World\nother');
  await fs.writeFile(path.join(root, 'src', 'beta.txt'), 'WORLD literal');
  assert.deepEqual((await tools.execute('find_files', { pattern: 'alpha' })).results, ['src/deep/alpha.js']);
  const got = await tools.execute('search_text', { query: 'world' });
  assert.deepEqual(got.results.map(r => [r.path, r.line]), [['src/beta.txt', 1], ['src/deep/alpha.js', 2]]);
  assert.equal(got.truncated, false);
  assert.ok(got.scanned >= 2);
});

test('read_lines paginates Unicode and enforces page bounds', async t => {
  const { root, tools } = await setup(t);
  await fs.writeFile(path.join(root, 'lines.txt'), 'α\nβ\n世界\nδ');
  const page = await tools.execute('read_lines', { path: 'lines.txt', start_line: 2, end_line: 3 });
  assert.deepEqual(page.lines, [{ line: 2, text: 'β' }, { line: 3, text: '世界' }]);
  await assert.rejects(tools.execute('read_lines', { path: 'lines.txt', start_line: 1, end_line: 202 }), /200/);
});

test('sensitive paths and symlinks are blocked; hidden build trees omitted', async t => {
  const { root, tools } = await setup(t);
  await fs.writeFile(path.join(root, '.env'), 'secret');
  await fs.mkdir(path.join(root, 'dist'));
  await fs.writeFile(path.join(root, 'dist', 'artifact.js'), 'needle');
  await fs.writeFile(path.join(root, 'safe.txt'), 'needle');
  await fs.symlink(path.join(root, 'safe.txt'), path.join(root, 'linked.txt'));
  await assert.rejects(tools.execute('read_lines', { path: '.env' }));
  assert.deepEqual((await tools.execute('find_files', { pattern: '' })).results, ['safe.txt']);
  assert.deepEqual((await tools.execute('search_text', { query: 'needle' })).results.map(r => r.path), ['safe.txt']);
});

test('preview_edit shows one exact change without mutation', async t => {
  const { root, tools } = await setup(t);
  const before = 'first\nold phrase\nlast\n';
  await fs.writeFile(path.join(root, 'edit.txt'), before);
  const preview = await tools.execute('preview_edit', { path: 'edit.txt', old_text: 'old phrase', new_text: 'new phrase' });
  assert.match(preview.diff, /-old phrase/);
  assert.match(preview.diff, /\+new phrase/);
  assert.equal(preview.old_occurrences, 1);
  assert.equal(preview.changed, false);
  assert.equal(await fs.readFile(path.join(root, 'edit.txt'), 'utf8'), before);
});

test('validates arguments and honors entry, text and result limits', async t => {
  const { root, tools } = await setup(t);
  await fs.writeFile(path.join(root, 'many.txt'), Array.from({ length: 250 }, (_, i) => `match ${i}`).join('\n'));
  await assert.rejects(tools.execute('search_text', { query: '' }), /vazio/);
  await assert.rejects(tools.execute('find_files', { max_results: 201 }), /max_results/);
  await assert.rejects(tools.execute('read_lines', { path: 'many.txt', start_line: 0 }), /start_line/);
  const result = await tools.execute('search_text', { query: 'match', max_results: 2 });
  assert.equal(result.results.length, 2);
  assert.equal(result.truncated, true);
});
