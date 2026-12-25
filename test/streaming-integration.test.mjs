import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { completion, runTask } from '../src/agent.mjs';
import { parseArgs } from '../src/config.mjs';
import { EmergencyStop } from '../src/runtime.mjs';
const params = { baseUrl: 'https://example.invalid/v1', apiKey: 'mock-only', model: 'mock', messages: [] };
const event = (delta, finish = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const done = 'data: [DONE]\n\n';
const call = (index = 0, args = '{}') => ({ index, id: `c${index}`, type: 'function', function: { name: 'write_file', arguments: args } });
const response = wire => new Response(wire, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });

test('streaming é opt-in explícito; última flag prevalece e não muda aprovações', () => {
  assert.equal(parseArgs([], {}).stream, false);
  assert.equal(parseArgs(['--stream'], {}).stream, true);
  assert.equal(parseArgs(['--stream', '--no-stream'], {}).stream, false);
  const conf = parseArgs(['--no-stream', '--stream'], {});
  assert.equal(conf.stream, true); assert.equal(conf.auto, false); assert.equal(conf.mode, 'build');
});

test('completion envia stream:true e mantém o contrato; JSON é fallback passivo na mesma resposta', async () => {
  for (const stream of [false, true]) {
    let count = 0;
    const result = await completion({ ...params, stream, fetchImpl: async (url, request) => {
      count++; const body = JSON.parse(request.body);
      assert.equal(body.stream, stream); assert.equal(body.max_tokens, 4096);
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'JSON legado' } }] }), { headers: { 'content-type': 'application/json' } });
    } });
    assert.equal(count, 1); assert.equal(result.message.content, 'JSON legado'); assert.ok(!result.streamed);
  }
});

test('SSE validado produz prévia e resposta sem duplicar onText', async () => {
  let preview = '', final = '', executed = 0;
  const result = await runTask({ prompt: 'teste', tools: { definitions: [], execute() { executed++; } }, onText: x => final += x,
    request: messages => completion({ ...params, messages, stream: true, onContent: x => preview += x,
      fetchImpl: async () => response(event({ role: 'assistant', content: 'Olá ' }) + event({ content: 'mundo' }, 'stop') + done) }) });
  assert.equal(preview, 'Olá mundo'); assert.equal(final, ''); assert.equal(result.text, preview); assert.equal(executed, 0);
});

test('ferramentas somente depois de DONE, com argumentos remontados e uma execução', async () => {
  let round = 0, executed = 0;
  const result = await runTask({ prompt: 'mock', onText() {}, tools: { definitions: [], execute(name, args) { executed++; assert.equal(name, 'write_file'); assert.deepEqual(args, { path: 'a.js' }); return { ok: true }; } },
    request: messages => completion({ ...params, messages, stream: true, fetchImpl: async () => {
      round++;
      if (round === 2) return response(event({ role: 'assistant', content: 'Concluído' }, 'stop') + done);
      const part = call(0, '{"path":');
      return response(event({ role: 'assistant', tool_calls: [part] }) + event({ tool_calls: [{ index: 0, function: { arguments: '"a.js"}' } }] }, 'tool_calls') + done);
    } }) });
  assert.equal(executed, 1); assert.equal(round, 2); assert.equal(result.modelText, 'Concluído');
});

for (const [name, wire] of Object.entries({
  'sem DONE': event({ role: 'assistant', tool_calls: [call()] }, 'tool_calls'),
  'DONE sem delimitador': event({ role: 'assistant', tool_calls: [call()] }, 'tool_calls') + 'data: [DONE]',
  'JSON quebrado': event({ role: 'assistant', tool_calls: [call()] }) + 'data: {bad}\n\n' + done,
  'erro provider': event({ role: 'assistant', tool_calls: [call()] }) + 'data: {"error":{"message":"não exibir segredo"}}\n\n' + done,
  'length': event({ role: 'assistant', tool_calls: [call()] }, 'length') + done,
  'content_filter': event({ role: 'assistant', tool_calls: [call()] }, 'content_filter') + done,
  'argumentos incompletos': event({ role: 'assistant', tool_calls: [call(0, '{')] }, 'tool_calls') + done,
  'segunda chamada inválida': event({ role: 'assistant', tool_calls: [call(), call(1, 'null')] }, 'tool_calls') + done,
  'dados após finish': event({ role: 'assistant', tool_calls: [call()] }, 'tool_calls') + event({ content: 'extra' }) + done,
  'ids duplicados': event({ role: 'assistant', tool_calls: [call(), { ...call(1), id: 'c0' }] }, 'tool_calls') + done,
})) test(`não executa ferramentas em ${name}`, async () => {
  let executed = 0, requests = 0;
  await assert.rejects(runTask({ prompt: 'mock', tools: { definitions: [], execute() { executed++; } }, onText() {},
    request: messages => completion({ ...params, messages, stream: true, fetchImpl: async () => { requests++; return response(wire); } }) }));
  assert.equal(executed, 0); assert.equal(requests, 1);
});

test('JSON legado valida todos os argumentos antes da primeira execução', async () => {
  let executed = 0;
  await assert.rejects(runTask({ prompt: 'mock', tools: { definitions: [], execute() { executed++; } }, request: async () => ({ message: { role: 'assistant', tool_calls: [call(), call(1, '{')] } }) }));
  assert.equal(executed, 0);
});

test('cancelamento externo interrompe SSE pendente sem repetição', async () => {
  let cancelled = false, count = 0;
  const controller = new AbortController();
  const pending = completion({ ...params, stream: true, signal: controller.signal, fetchImpl: async () => {
    count++; return new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { 'content-type': 'text/event-stream' } });
  } });
  setTimeout(() => controller.abort(new EmergencyStop('cancelado no mock')), 20);
  await assert.rejects(pending, error => error.name === 'EmergencyStop');
  assert.equal(cancelled, true); assert.equal(count, 1);
});

test('PARAR é verificado durante resposta pendente, não só entre rodadas', async () => {
  let stop = false, cancelled = false;
  const pending = completion({ ...params, stream: true, stopPollMs: 5, checkStop: async () => { if (stop) throw new EmergencyStop(); }, fetchImpl: async () => new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { 'content-type': 'text/event-stream' } }) });
  setTimeout(() => { stop = true; }, 20);
  await assert.rejects(pending, e => e.name === 'EmergencyStop'); assert.ok(cancelled);
});

test('timeout e falha HTTP não repetem nem expõem o corpo da API', async () => {
  let count = 0;
  await assert.rejects(completion({ ...params, stream: true, fetchImpl: async () => { count++; return new Response('segredo-body', { status: 400 }); } }), error => /HTTP 400/.test(error.message) && !/segredo-body/.test(error.message));
  assert.equal(count, 1);
  await assert.rejects(completion({ ...params, stream: true, timeoutMs: 20, fetchImpl: async () => new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } }) }), /Tempo limite/);
});

async function localApi(t, handler) {
  const sockets = new Set();
  const server = http.createServer(handler);
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { for (const s of sockets) s.destroy(); server.close(); });
  return `http://127.0.0.1:${server.address().port}/v1`;
}
const CLI = new URL('../bin/orus.mjs', import.meta.url).pathname;
async function temp(t) { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-stream-')); t.after(() => fs.rm(root, { recursive: true, force: true })); return root; }
function launch(root, url, args = []) {
  return spawn(process.execPath, [CLI, '--project', root, '--no-project-context', ...args, 'Explique'], { env: { ...process.env, ORUS_API_KEY: 'fake-stream-key', ORUS_MODEL: 'mock', ORUS_BASE_URL: url }, stdio: ['pipe', 'pipe', 'pipe'] });
}
function exit(child) { return new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => resolve(code)); }); }

test('CLI localhost mostra texto antes de DONE, redige segredo e salva apenas mensagem completa', async t => {
  const root = await temp(t); let requests = 0, release;
  const api = await localApi(t, async (req, res) => {
    let raw = ''; for await (const b of req) raw += b;
    assert.equal(JSON.parse(raw).stream, true); requests++;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(event({ role: 'assistant', content: 'Prévia visível antes da conclusão. '.repeat(30) }));
    release = () => res.end(event({ content: 'fake-stream-' }) + event({ content: 'key fim.' }, 'stop') + done);
  });
  const child = launch(root, api, ['--stream', '--sessions']); const finished = exit(child); let output = '', released = false;
  child.stdout.on('data', b => { output += b; if (!released && output.includes('[ORUS / prévia]') && release) { released = true; release(); } });
  child.stderr.on('data', b => output += b);
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000); t.after(() => clearTimeout(timer));
  assert.equal(await finished, 0, output); assert.ok(released); assert.equal(requests, 1); assert.ok(!output.includes('fake-stream-key'));
  const files = await fs.readdir(path.join(root, '.orus/sessions'));
  const session = JSON.parse(await fs.readFile(path.join(root, '.orus/sessions', files.find(f => f.endsWith('.json'))), 'utf8'));
  assert.ok(JSON.stringify(session).includes('fim.')); assert.ok(!JSON.stringify(session).includes('fake-stream-key'));
});

test('CLI PARAR cancela conexão travada e não executa escrita proposta', async t => {
  const root = await temp(t); let count = 0;
  const api = await localApi(t, async (req, res) => {
    for await (const _ of req) {} count++;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(event({ role: 'assistant', tool_calls: [call(0, '{"path":"bad.txt","content":"bad"}')] }));
    await fs.mkdir(path.join(root, '.orus'), { recursive: true }); await fs.writeFile(path.join(root, '.orus/PARAR'), 'stop');
  });
  const child = launch(root, api, ['--stream', '--auto']); const finished = exit(child); let output = '';
  child.stdout.on('data', b => output += b); child.stderr.on('data', b => output += b);
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000); t.after(() => clearTimeout(timer));
  assert.equal(await finished, 0, output); assert.equal(count, 1); await assert.rejects(fs.stat(path.join(root, 'bad.txt')), { code: 'ENOENT' });
});
