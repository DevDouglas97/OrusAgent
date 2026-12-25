import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const NODE = process.execPath;
const CLI = fileURLToPath(new URL('../bin/orus.mjs', import.meta.url));
const SECRET = 'TEST_SECRET_VALUE';

async function fixture(t, handler) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-ci-'));
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    requests.push({ headers: req.headers, payload });
    try { await handler({ req, res, payload, requests, root }); }
    catch (error) { res.statusCode = 500; res.end(JSON.stringify({ error: error.message })); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, requests, baseUrl: `http://127.0.0.1:${port}/v1` };
}
function reply(res, message, finish_reason = 'stop') {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ finish_reason, message }] }));
}
async function cli(args, root, baseUrl, opts = {}) {
  const env = { ...process.env, ORUS_BASE_URL: baseUrl, ORUS_MODEL: 'mock', ORUS_API_KEY: 'fakekey', TEST_SECRET_VALUE: SECRET };
  delete env.OPENAI_API_KEY;
  return execFileAsync(NODE, [CLI, ...args], { cwd: root, env, timeout: opts.timeout ?? 10000, maxBuffer: 1024 * 1024 });
}
function call(id, name, args) { return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } }; }

 test('flags fail early, automatic tools audit safely, and manual non-TTY writes remain denied', async t => {
  const f = await fixture(t, ({ res }) => { throw new Error(`Unexpected request`); });
  await assert.rejects(cli(['--auto'], f.root, f.baseUrl), /--auto exige --project/);
  await assert.rejects(cli(['--project', f.root, '--ciclo', '299', '--tarefa-arquivo', 'task.txt'], f.root, f.baseUrl), /pelo menos 300/);
  assert.equal(f.requests.length, 0, 'validation must happen before network access');

  await fs.writeFile(path.join(f.root, 'existing.txt'), 'original contents');
  const auto = await fixture(t, ({ res, requests }) => {
    const n = requests.length;
    if (n === 1) reply(res, { role: 'assistant', tool_calls: [
      call('write', 'write_file', { path: 'existing.txt', content: 'replacement contents' }),
      call('cmd', 'run_command', { command: "printf 'safe-output'" }),
    ] }, 'tool_calls');
    else reply(res, { role: 'assistant', content: 'Concluído.' });
  });
  // Use the same project root as the fixture server.
  await fs.writeFile(path.join(auto.root, 'existing.txt'), 'original contents');
  await cli(['--project', auto.root, '--auto', 'faça as ações solicitadas'], auto.root, auto.baseUrl);
  assert.equal((await fs.readFile(path.join(auto.root, 'existing.txt'), 'utf8')), 'replacement contents');
  const backupDir = path.join(auto.root, '.orus', 'backups');
  assert.ok((await fs.stat(backupDir)).isDirectory());
  assert.equal((await fs.readdir(backupDir)).length, 1);
  const logText = await fs.readFile(path.join(auto.root, '.orus/logs/acoes.jsonl'), 'utf8');
  const rows = logText.trim().split('\n').map(JSON.parse);
  for (const row of rows.filter(r => ['write_file', 'run_command'].includes(r.tool))) {
    assert.ok(Number.isFinite(Date.parse(row.timestamp)));
    assert.equal(row.approval, 'automatic');
    assert.ok(JSON.stringify(row.args).length < 10000);
  }
  const cmdRow = rows.find(r => r.tool === 'run_command');
  assert.equal(cmdRow.result.output.trim(), 'safe-output');
  assert.ok(cmdRow.result.output.length <= 2000);

  const manual = await fixture(t, ({ res, requests }) => requests.length === 1
    ? reply(res, { role: 'assistant', tool_calls: [call('w', 'write_file', { path: 'no.txt', content: 'denied' })] }, 'tool_calls')
    : reply(res, { role: 'assistant', content: 'Ação negada.' }));
  await cli(['--project', manual.root, 'escreva arquivo'], manual.root, manual.baseUrl);
  await assert.rejects(fs.access(path.join(manual.root, 'no.txt')));
  assert.match(await fs.readFile(path.join(manual.root, '.orus/logs/acoes.jsonl'), 'utf8'), /"approval":"denied"/);
 });

test('secret redaction in tool results, follow-up payloads, and audit logs', async t => {
  const f = await fixture(t, ({ res, requests }) => {
    if (requests.length === 1) reply(res, { role: 'assistant', tool_calls: [call('r', 'read_file', { path: 'secret.txt' }), call('c', 'run_command', { command: `printf '${SECRET}'` })] }, 'tool_calls');
    else reply(res, { role: 'assistant', content: 'Não exibirei conteúdo sensível.' });
  });
  await fs.writeFile(path.join(f.root, 'secret.txt'), SECRET);
  await cli(['--project', f.root, '--auto', 'leia arquivo e execute comando'], f.root, f.baseUrl);
  const next = f.requests.slice(1).map(r => JSON.stringify(r.payload.messages)).join('\n');
  assert.ok(next.includes('[REDACTED]'));
  assert.ok(!next.includes(SECRET));
  const logs = await fs.readFile(path.join(f.root, '.orus/logs/acoes.jsonl'), 'utf8');
  assert.ok(!logs.includes(SECRET));
  assert.ok(logs.includes('[REDACTED]'));
  assert.ok(f.requests.every(r => r.headers.authorization === 'Bearer fakekey'));
});

test('PARAR before launch avoids API and preserves the stop file', async t => {
  const f = await fixture(t, () => assert.fail('API must not be called'));
  await fs.mkdir(path.join(f.root, '.orus'));
  const stop = path.join(f.root, '.orus/PARAR'); await fs.writeFile(stop, 'stop');
  const { stdout } = await cli(['--project', f.root, '--auto', 'task'], f.root, f.baseUrl);
  assert.match(stdout, /interrompido/);
  assert.equal(await fs.readFile(stop, 'utf8'), 'stop');
  assert.equal(f.requests.length, 0);
});

test('PARAR created by the first tool blocks the next tool in the same response', async t => {
  const f = await fixture(t, ({ res }) => reply(res, { role: 'assistant', tool_calls: [
    call('stop', 'run_command', { command: "printf 'done'; touch .orus/PARAR" }),
    call('write', 'write_file', { path: 'must-not-exist.txt', content: 'blocked' }),
  ] }, 'tool_calls'));
  const { stdout } = await cli(['--project', f.root, '--auto', 'pare depois da primeira ferramenta'], f.root, f.baseUrl);
  assert.match(stdout, /interrompido/);
  await assert.rejects(fs.access(path.join(f.root, 'must-not-exist.txt')));
  assert.ok(await fs.stat(path.join(f.root, '.orus/PARAR')));
});

test('daemon read-only emits state/report and stops promptly when PARAR is created', async t => {
  const f = await fixture(t, ({ res, payload }) => {
    const tools = payload.tools.flatMap(t => t.function ? [t.function.name] : []);
    assert.deepEqual([...tools].sort(), ['list_files', 'read_file', 'find_files', 'search_text', 'read_lines', 'preview_edit', 'project_info', 'question', 'preview_patch'].sort());
    assert.ok(payload.messages.some(m => m.role === 'user' && /Estado anterior/.test(m.content) && /Observação restrita/.test(m.content)));
    reply(res, { role: 'assistant', content: 'Relatório de teste.' });
  });
  await fs.writeFile(path.join(f.root, 'task.txt'), 'Faça um relatório de observação.');
  const serviceFile = path.join(f.root, 'servicos.txt');
  await assert.rejects(fs.access(serviceFile));
  const child = execFile(NODE, [CLI, '--project', f.root, '--read-only', '--ciclo', '300', '--tarefa-arquivo', 'task.txt'], {
    cwd: f.root, timeout: 10000, env: { ...process.env, ORUS_BASE_URL: f.baseUrl, ORUS_MODEL: 'mock', ORUS_API_KEY: 'fakekey' }, maxBuffer: 1024 * 1024,
  });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  let stdout = '', stderr = '';
  child.stdout?.on('data', d => stdout += d); child.stderr?.on('data', d => stderr += d);
  const deadline = Date.now() + 5000;
  let state, reports;
  while (Date.now() < deadline) {
    try {
      state = JSON.parse(await fs.readFile(path.join(f.root, '.orus/estado.json'), 'utf8'));
      reports = await fs.readdir(path.join(f.root, '.orus/relatorios'));
      const rows = (await fs.readFile(path.join(f.root, '.orus/logs/acoes.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      if (state.executions >= 1 && reports.length && rows.some(row => row.tool === 'cycle')) break;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(state?.executions >= 1, `state not created; ${stderr}`);
  assert.ok(reports.some(name => /^\d{4}-\d{2}-\d{2}-\d{4}\.md$/.test(name)));
  const log = (await fs.readFile(path.join(f.root, '.orus/logs/acoes.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(log.some(row => row.tool === 'cycle'));
  assert.ok(log.every(row => !row.tool.startsWith('observation_command') || !JSON.stringify(row.args).includes('systemctl')));
  await fs.writeFile(path.join(f.root, '.orus/PARAR'), 'stop');
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`daemon did not stop in time: ${stdout} ${stderr}`)), 2000);
    child.once('exit', (code, signal) => { clearTimeout(timer); assert.equal(code, 0, `signal=${signal}; ${stderr}`); resolve(); });
  });
});
