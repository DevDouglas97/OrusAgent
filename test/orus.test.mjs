import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createTools, definitions, FILE_LIMIT } from '../src/tools.mjs';
import { completion, runTask, validateEndpoint } from '../src/agent.mjs';
import { VERSION } from '../src/identity.mjs';
const exec = promisify(execFile);
const cli = new URL('../bin/orus.mjs', import.meta.url).pathname;
async function setup(t, opts = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, tools: await createTools({ root, ...opts }) };
}

test('leitura e listagem simples, omitindo segredos', async t => {
  const { root, tools } = await setup(t);
  await fs.writeFile(path.join(root, 'app.js'), 'ok');
  await fs.writeFile(path.join(root, '.env'), 'SECRET=not-real');
  assert.equal((await tools.execute('read_file', { path: 'app.js' })).content, 'ok');
  assert.deepEqual(await tools.execute('list_files', {}), [{ name: 'app.js', type: 'file' }]);
});
test('bloqueia traversal, caminho absoluto, segredos, symlinks e binários', async t => {
  const { root, tools } = await setup(t);
  await fs.symlink(os.tmpdir(), path.join(root, 'link'));
  await fs.writeFile(path.join(root, 'binary'), Buffer.from([0, 1]));
  for (const p of ['../file', '/etc/passwd', '.env', '.env.local', '.git/config', '.ssh/config', 'file.pem', 'link/test', 'binary']) {
    await assert.rejects(tools.execute('read_file', { path: p }), undefined, p);
  }
});
test('limite de arquivo e rejeição de arquivo grande', async t => {
  const { root, tools } = await setup(t, { approve: async () => true });
  await fs.writeFile(path.join(root, 'big'), 'x'.repeat(FILE_LIMIT + 1));
  await assert.rejects(tools.execute('read_file', { path: 'big' }));
  await assert.rejects(tools.execute('write_file', { path: 'big2', content: 'x'.repeat(FILE_LIMIT + 1) }));
});
test('recusa impede escrita e comando', async t => {
  const { root, tools } = await setup(t);
  assert.deepEqual(await tools.execute('write_file', { path: 'a.txt', content: 'test' }), { cancelled: true });
  assert.deepEqual(await tools.execute('run_command', { command: 'touch forbidden' }), { cancelled: true });
  assert.deepEqual(await fs.readdir(root), []);
});
test('escritas confirmadas, backup e replace único', async t => {
  const approvals = [];
  const { root, tools } = await setup(t, { approve: async detail => { approvals.push(detail); return true; } });
  await tools.execute('write_file', { path: 'src/app.js', content: 'hello world' });
  const result = await tools.execute('replace_text', { path: 'src/app.js', old_text: 'world', new_text: '$& Orus' });
  assert.equal(await fs.readFile(path.join(root, 'src/app.js'), 'utf8'), 'hello $& Orus');
  assert.equal(await fs.readFile(path.join(root, result.backup), 'utf8'), 'hello world');
  assert.equal(approvals.length, 2);
  await assert.rejects(tools.execute('replace_text', { path: 'src/app.js', old_text: 'missing', new_text: 'x' }));
});
test('modo leitura bloqueia todas mutações mesmo com chamada direta', async t => {
  const { tools } = await setup(t, { readOnly: true, approve: async () => true });
  assert.ok(tools.definitions.length >= 6);
  assert.ok(tools.definitions.every(d => !['write_file', 'replace_text', 'run_command', 'check_syntax', 'run_tests', 'apply_patch'].includes(d.function.name)));
  for (const name of ['write_file', 'replace_text', 'run_command']) await assert.rejects(tools.execute(name, { path: 'a', content: 'x', command: 'true' }), /somente leitura/);
});
test('pasta de backup symlink é rejeitada', async t => {
  const { root, tools } = await setup(t, { approve: async () => true });
  await fs.writeFile(path.join(root, 'a'), 'original');
  await fs.symlink(os.tmpdir(), path.join(root, '.orus'));
  await assert.rejects(tools.execute('write_file', { path: 'a', content: 'novo' }), /symlink/);
  assert.equal(await fs.readFile(path.join(root, 'a'), 'utf8'), 'original');
});
test('comando aprovado roda sem chave de API no ambiente', async t => {
  const { tools } = await setup(t, { approve: async () => true });
  const old = process.env.ORUS_API_KEY;
  process.env.ORUS_API_KEY = 'fake-test-key';
  try {
    const result = await tools.execute('run_command', { command: 'printf "%s" "${ORUS_API_KEY:-removed}"' });
    assert.equal(result.code, 0); assert.equal(result.output, 'removed');
  } finally { if (old === undefined) delete process.env.ORUS_API_KEY; else process.env.ORUS_API_KEY = old; }
});
test('endpoint só permite TLS ou localhost, sem credenciais', () => {
  assert.equal(validateEndpoint('https://example.com/v1/'), 'https://example.com/v1');
  assert.equal(validateEndpoint('http://127.0.0.1:1234/v1'), 'http://127.0.0.1:1234/v1');
  for (const value of ['http://example.com/v1', 'https://user:pass@example.com', 'https://example.com?key=x', 'file:///tmp/api']) assert.throws(() => validateEndpoint(value));
});
test('agente completa rodada com ferramenta e resposta final', async t => {
  const { root, tools } = await setup(t);
  await fs.writeFile(path.join(root, 'a'), 'test');
  let requests = 0;
  const texts = [];
  const result = await runTask({ prompt: 'Leia a', tools, onText: x => texts.push(x), request: async messages => {
    requests++;
    if (requests === 1) return { message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a"}' } }] } };
    assert.equal(JSON.parse(messages.at(-1).content).content, 'test');
    return { message: { role: 'assistant', content: 'Li o arquivo.' } };
  } });
  assert.equal(result.steps, 2); assert.deepEqual(texts, ['Li o arquivo.']);
});
test('máximo de rodadas não executa a última ação', async t => {
  const { tools } = await setup(t);
  let executed = false;
  tools.execute = async () => { executed = true; };
  await assert.rejects(runTask({ prompt: 'test', tools, maxSteps: 1, request: async () => ({ message: { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'list_files', arguments: '{}' } }] } }) }), /rodadas/);
  assert.equal(executed, false);
});
test('API mock local e CLI somente leitura: integração ponta a ponta', async t => {
  const { root } = await setup(t);
  await fs.writeFile(path.join(root, 'app.js'), 'console.log("Orus")');
  let requests = 0;
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    requests++;
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, 'Bearer fake-key');
    assert.equal(payload.model, 'mock-model');
    assert.equal(payload.tools.length, definitions.filter(d => !['write_file', 'replace_text', 'run_command', 'check_syntax', 'run_tests', 'apply_patch'].includes(d.function.name)).length);
    const message = requests === 1
      ? { role: 'assistant', content: null, tool_calls: [{ id: 'read1', type: 'function', function: { name: 'read_file', arguments: '{"path":"app.js"}' } }] }
      : { role: 'assistant', content: 'O arquivo imprime Orus.' };
    if (requests === 2) assert.match(payload.messages.at(-1).content, /console.log/);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ finish_reason: requests === 1 ? 'tool_calls' : 'stop', message }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { stdout } = await exec(process.execPath, [cli, '--project', root, '--read-only', 'Explique app.js'], { env: { ...process.env, ORUS_API_KEY: 'fake-key', ORUS_MODEL: 'mock-model', ORUS_BASE_URL: `http://127.0.0.1:${server.address().port}/v1` } });
  assert.match(stdout, /O arquivo imprime Orus/); assert.equal(requests, 2);
});
test('API HTTP inválido e truncamento não são repetidos', async () => {
  let count = 0;
  const params = { baseUrl: 'https://example.com/v1', apiKey: 'fake', model: 'fake', messages: [], tools: [] };
  await assert.rejects(completion({ ...params, fetchImpl: async () => { count++; return new Response('private', { status: 401 }); } }), /HTTP 401/);
  assert.equal(count, 1);
  await assert.rejects(completion({ ...params, fetchImpl: async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { role: 'assistant', content: 'partial' } }] })) }), /truncada/);
});
test('CLI help e doctor não exigem rede', async () => {
  const { stdout } = await exec(process.execPath, [cli, '--help']);
  assert.ok(stdout.includes(`Orus ${VERSION}`));
  const doctor = await exec(process.execPath, [cli, '--doctor'], { env: { ...process.env, ORUS_API_KEY: 'fake-key', ORUS_MODEL: 'fake-model', ORUS_BASE_URL: 'https://example.com/v1' } });
  assert.match(doctor.stdout, /Nenhuma chamada de rede/);
  assert.doesNotMatch(doctor.stdout, /fake-key/);
});

test('UTF-8 inválido não pode ser lido ou sobrescrito', async t => {
  const { root, tools } = await setup(t, { approve: async () => true });
  await fs.writeFile(path.join(root, 'invalid.txt'), Buffer.from([0xc3, 0x28]));
  await assert.rejects(tools.execute('read_file', { path: 'invalid.txt' }), /UTF-8/);
  await assert.rejects(tools.execute('write_file', { path: 'invalid.txt', content: 'replacement' }), /UTF-8/);
  assert.deepEqual(await fs.readFile(path.join(root, 'invalid.txt')), Buffer.from([0xc3, 0x28]));
});
test('ID de ferramenta duplicado é rejeitado antes de executar a rodada', async t => {
  const { tools } = await setup(t);
  let count = 0;
  tools.execute = async () => { count++; };
  const call = { id: 'same', type: 'function', function: { name: 'list_files', arguments: '{}' } };
  await assert.rejects(runTask({ prompt: 'test', tools, request: async () => ({ message: { role: 'assistant', content: null, tool_calls: [call, call] } }) }), /duplicado/);
  assert.equal(count, 0);
});
test('resposta incompleta da API é rejeitada', async () => {
  await assert.rejects(completion({ baseUrl: 'https://example.com/v1', apiKey: 'fake', model: 'fake', messages: [], tools: [], fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'incomplete' } }] })) }), /não concluiu/);
});
test('CLI sem TTY nega escrita pedida pela API', async t => {
  const { root } = await setup(t);
  let requests = 0;
  const server = http.createServer(async (req, res) => {
    let text = ''; for await (const chunk of req) text += chunk;
    const payload = JSON.parse(text);
    requests++;
    const message = requests === 1
      ? { role: 'assistant', content: null, tool_calls: [{ id: 'write1', type: 'function', function: { name: 'write_file', arguments: '{"path":"forbidden.txt","content":"no"}' } }] }
      : { role: 'assistant', content: 'Escrita cancelada.' };
    if (requests === 2) assert.equal(JSON.parse(payload.messages.at(-1).content).cancelled, true);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ finish_reason: requests === 1 ? 'tool_calls' : 'stop', message }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { stdout } = await exec(process.execPath, [cli, '--project', root, 'Escreva um arquivo'], { env: { ...process.env, ORUS_API_KEY: 'fake-key', ORUS_MODEL: 'mock-model', ORUS_BASE_URL: `http://127.0.0.1:${server.address().port}/v1` } });
  assert.match(stdout, /Negado: confirmação exige terminal interativo/);
  assert.deepEqual((await fs.readdir(root)).filter(name => name !== '.orus'), []);
  await assert.rejects(fs.stat(path.join(root, 'forbidden.txt')), { code: 'ENOENT' });
  const rows = (await fs.readFile(path.join(root, '.orus/logs/acoes.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows.at(-1).approval, 'denied');
});
