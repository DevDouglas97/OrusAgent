import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../src/config.mjs';
const exec = promisify(execFile);
const CLI = fileURLToPath(new URL('../bin/orus.mjs', import.meta.url));
const env = () => ({ ...process.env, ORUS_API_KEY: '', OPENAI_API_KEY: '', ORUS_MODEL: '', OPENAI_MODEL: '', ORUS_BASE_URL: 'https://example.com/v1' });
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-tui-cli-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('TUI só ativa por flag e não altera as restrições de auto, leitura e ciclo', () => {
  assert.equal(parseArgs([], { ORUS_TUI: 'true' }).tui, false);
  const manual = parseArgs(['--tui']);
  assert.equal(manual.tui, true); assert.equal(manual.auto, false);
  assert.throws(() => parseArgs(['--tui', '--auto']), /--project explícito/);
  assert.throws(() => parseArgs(['--tui', '--ciclo', '299', '--tarefa-arquivo', 'tarefa.txt']), /300/);
  const readonly = parseArgs(['--tui', '--read-only', '--ciclo', '300', '--tarefa-arquivo', 'tarefa.txt']);
  assert.equal(readonly.readOnly, true); assert.equal(readonly.auto, false);
});

test('catálogo com --tui continua JSON offline puro de 13 ou oito ferramentas', async t => {
  const root = await fixture(t);
  for (const [readonly, count] of [[false, 15], [true, 9]]) {
    const { stdout, stderr } = await exec(process.execPath, [CLI, '--project', root, '--tui', '--tools', ...(readonly ? ['--read-only'] : [])], { env: env() });
    assert.equal(JSON.parse(stdout).tools.length, count);
    assert.equal(stderr, '');
    assert.equal(stdout.includes('\x1b'), false);
  }
  assert.deepEqual(await fs.readdir(root), []);
});

test('prévia sem TTY explica a limitação sem API, credenciais ou arquivos operacionais', async t => {
  const root = await fixture(t);
  const { stdout, stderr } = await exec(process.execPath, [CLI, '--tui-demo'], { cwd: root, env: env() });
  assert.match(stdout, /exige terminal interativo/);
  assert.match(stdout, /Nenhuma API ou ação executada/);
  assert.equal(stdout.includes('\x1b'), false);
  assert.equal(stderr, '');
  assert.deepEqual(await fs.readdir(root), []);
});

test('fallback --tui sem TTY mantém aprovação manual negada para escrita e testes', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'safe.test.mjs'), "import fs from 'node:fs'; fs.writeFileSync('forbidden-test.txt','executado');\n");
  let requests = 0, failure;
  const server = http.createServer(async (req, res) => {
    try {
      let text = ''; for await (const chunk of req) text += chunk;
      const payload = JSON.parse(text);
      requests++;
      assert.equal(payload.tools.length, 15);
      let message;
      if (requests === 1) message = { role: 'assistant', content: null, tool_calls: [
        { id: 'write', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'forbidden.txt', content: 'não escrever' }) } },
        { id: 'tests', type: 'function', function: { name: 'run_tests', arguments: JSON.stringify({ paths: ['safe.test.mjs'] }) } },
      ] };
      else {
        const results = payload.messages.filter(item => item.role === 'tool').map(item => JSON.parse(item.content));
        assert.equal(results[0].cancelled, true);
        assert.match(results[1].error, /não foi aprovada/);
        message = { role: 'assistant', content: 'Ações negadas corretamente.' };
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ finish_reason: requests === 1 ? 'tool_calls' : 'stop', message }] }));
    } catch (error) { failure = error; res.writeHead(500); res.end('{}'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { stdout, stderr } = await exec(process.execPath, [CLI, '--tui', '--project', root, 'Teste as aprovações sem terminal'], { env: { ...env(), ORUS_API_KEY: 'fake-tui-key', ORUS_MODEL: 'mock-tui', ORUS_BASE_URL: `http://127.0.0.1:${server.address().port}/v1` }, timeout: 10000 });
  if (failure) throw failure;
  assert.equal(requests, 2);
  assert.match(stderr, /usando CLI simples/);
  assert.match(stdout, /Ações negadas corretamente/);
  assert.equal((stdout + stderr).includes('\x1b'), false);
  for (const name of ['forbidden.txt', 'forbidden-test.txt']) await assert.rejects(fs.stat(path.join(root, name)), { code: 'ENOENT' });
  const rows = (await fs.readFile(path.join(root, '.orus/logs/acoes.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(rows.filter(row => row.tool !== 'read_file').map(row => row.approval), ['denied', 'denied']);
  assert.deepEqual(rows.filter(row => row.tool === 'read_file').map(row => row.args.path), ['ORUS.md', 'AGENTS.md']);
});
