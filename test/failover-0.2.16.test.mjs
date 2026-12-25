import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { completion, describeIncompatible } from '../src/agent.mjs';
import { parseProviders, resolveProviders, classifyFailure, createProviderRouter } from '../src/providers.mjs';
import { parseArgs } from '../src/config.mjs';
const exec = promisify(execFile);
const cli = new URL('../bin/orus.mjs', import.meta.url).pathname;

const base = (extra = {}) => ({ providers: [
  { name: 'a', baseUrl: 'https://a.example/v1', model: 'ma', apiKeyEnv: 'A_KEY', trainsOnData: 'no' },
  { name: 'b', baseUrl: 'https://b.example/v1', model: 'mb', apiKeyEnv: 'B_KEY' },
], ...extra });
const text = value => JSON.stringify(value);
const ok = () => new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } });

test('providers.json: validação estrita e chave nunca no arquivo', () => {
  const parsed = parseProviders(text(base()));
  assert.equal(parsed.strategy, 'failover'); assert.equal(parsed.maxSwitches, 3); assert.equal(parsed.cooldownSeconds, 120);
  assert.equal(parsed.providers[1].trainsOnData, 'unknown');
  assert.throws(() => parseProviders('{'), /JSON inválido/);
  assert.throws(() => parseProviders(text({ providers: [] })), /pelo menos um/);
  assert.throws(() => parseProviders(text({ providers: [{ name: 'a', baseUrl: 'https://a.example/v1', model: 'm', apiKeyEnv: 'K', apiKey: 'sk-segredo' }] })), /nunca coloque chaves/);
  assert.throws(() => parseProviders(text({ providers: [{ name: 'a', baseUrl: 'https://a.example/v1', model: 'm', apiKeyEnv: 'sk-abc123-def' }] })), /NOME de uma variável/);
  assert.throws(() => parseProviders(text({ providers: [{ name: 'a', baseUrl: 'http://a.example/v1', model: 'm', apiKeyEnv: 'K' }] })), /HTTPS/);
  assert.throws(() => parseProviders(text({ providers: [{ name: 'a', baseUrl: 'https://a.example/v1?x=1', model: 'm', apiKeyEnv: 'K' }] })), /query/);
  assert.throws(() => parseProviders(text({ providers: base().providers.map(p => ({ ...p, name: 'a' })) })), /repetido/);
  assert.throws(() => parseProviders(text(base({ strategy: 'aleatorio' }))), /strategy/);
  assert.throws(() => parseProviders(text(base({ maxSwitches: 99 }))), /maxSwitches/);
  assert.throws(() => parseProviders(text(base({ cooldownSeconds: 1 }))), /cooldownSeconds/);
  assert.throws(() => parseProviders(text(base({ extra: 1 }))), /desconhecido/);
  assert.throws(() => parseProviders(text({ providers: [{ ...base().providers[0], trainsOnData: 'talvez' }] })), /trainsOnData/);
  assert.throws(() => parseProviders(text({ providers: [{ ...base().providers[0], foo: 1 }] })), /desconhecido/);
});

test('chaves vêm do ambiente; provedor sem chave fica de fora', () => {
  const config = parseProviders(text(base()));
  const resolved = resolveProviders(config, { A_KEY: ' chave-a ' });
  assert.deepEqual(resolved.providers.map(p => [p.name, p.apiKey]), [['a', 'chave-a']]);
  assert.deepEqual(resolved.skipped.map(p => p.apiKeyEnv), ['B_KEY']);
  assert.throws(() => resolveProviders(config, {}), /nenhum provedor tem chave/);
});

test('classificação: 429/5xx/timeout/conexão trocam; 401/403 são auth (troca com pausa longa desde a 0.2.18)', () => {
  for (const status of [429, 500, 502, 503, 504]) assert.equal(classifyFailure({ httpStatus: status }).kind, 'switch');
  for (const status of [401, 403]) assert.equal(classifyFailure({ httpStatus: status }).kind, 'auth');
  for (const status of [400, 404, 422]) assert.equal(classifyFailure({ httpStatus: status }).kind, 'fatal');
  assert.equal(classifyFailure({ timeout: true }).kind, 'switch');
  assert.equal(classifyFailure({ network: true }).kind, 'switch');
  assert.equal(classifyFailure(new Error('Resposta incompatível')).kind, 'fatal');
});

function makeRouter(complete, overrides = {}, extra = {}) {
  const config = resolveProviders(parseProviders(text(base(overrides))), { A_KEY: 'ka', B_KEY: 'kb' });
  let clock = 1000;
  const events = { switches: [], calls: [], notices: [] };
  const router = createProviderRouter({ config, complete, now: () => clock,
    onSwitch: e => events.switches.push(e), onCall: e => events.calls.push(e), onNotice: m => events.notices.push(m), ...extra });
  return { router, events, advance: ms => { clock += ms; } };
}
const fail = httpStatus => Object.assign(new Error(`HTTP ${httpStatus}`), { httpStatus });

test('failover: 429 no primeiro refaz a chamada no segundo com o mesmo histórico e a chave dele', async () => {
  const seen = [];
  const { router, events } = makeRouter(async args => { seen.push(args); if (args.model === 'ma') throw fail(429); return { message: { role: 'assistant', content: 'oi' }, usage: { total_tokens: 7 } }; });
  const messages = [{ role: 'user', content: 'x' }];
  const result = await router.call({ messages, tools: [] });
  assert.equal(result.provider, 'b');
  assert.deepEqual(seen.map(s => [s.baseUrl, s.model, s.apiKey]), [['https://a.example/v1', 'ma', 'ka'], ['https://b.example/v1', 'mb', 'kb']]);
  assert.ok(seen.every(s => s.messages === messages));
  assert.equal(events.switches.length, 1);
  assert.equal(events.switches[0].from, 'a'); assert.equal(events.switches[0].to, 'b'); assert.equal(events.switches[0].reason, 'HTTP 429');
  assert.equal(events.calls[0].provider, 'b');
});

test('cooldown: provedor com problema pausa e volta depois do tempo', async () => {
  let aFails = true; const order = [];
  const { router, advance } = makeRouter(async args => { order.push(args.model); if (args.model === 'ma' && aFails) throw fail(500); return { message: { role: 'assistant', content: 'ok' } }; });
  await router.call({ messages: [] });
  assert.deepEqual(order, ['ma', 'mb']);
  router.beginTask(); order.length = 0;
  await router.call({ messages: [] });
  assert.deepEqual(order, ['mb'], 'a ainda está em pausa');
  assert.equal(router.status()[0].ready, false);
  advance(121000); aFails = false; order.length = 0; router.beginTask();
  const result = await router.call({ messages: [] });
  assert.equal(result.provider, 'a');
});

test('limite de trocas por pedido e todos em pausa param com mensagem clara', async () => {
  const { router } = makeRouter(async () => { throw fail(503); });
  await assert.rejects(router.call({ messages: [] }), /não há outro disponível|falharam/);
  const calls = [];
  const three = (() => {
    const providers = ['a', 'b', 'c', 'd'].map(name => ({ name, baseUrl: `https://${name}.example/v1`, model: `m${name}`, apiKeyEnv: `${name.toUpperCase()}_KEY` }));
    const config = resolveProviders(parseProviders(text({ maxSwitches: 1, providers })), { A_KEY: '1', B_KEY: '2', C_KEY: '3', D_KEY: '4' });
    return createProviderRouter({ config, complete: async a => { calls.push(a.model); throw fail(429); } });
  })();
  await assert.rejects(three.call({ messages: [] }), /Limite de 1 trocas/);
  assert.deepEqual(calls, ['ma', 'mb']);
  const { router: paused } = makeRouter(async () => { throw fail(429); });
  await assert.rejects(paused.call({ messages: [] }));
  paused.beginTask();
  await assert.rejects(paused.call({ messages: [] }), /em pausa/);
});

test('401/403 trocam com pausa longa e param se todos recusarem; fatal não troca; parcial nunca troca', async () => {
  for (const status of [401, 403]) {
    let n = 0;
    const { router } = makeRouter(async () => { n++; throw fail(status); });
    await assert.rejects(router.call({ messages: [] }), /Todos os provedores recusaram a chave/);
    assert.equal(n, 2);
  }
  let n = 0;
  const { router } = makeRouter(async () => { n++; throw fail(400); });
  await assert.rejects(router.call({ messages: [] }), /HTTP 400/); assert.equal(n, 1);
  n = 0;
  const partial = makeRouter(async () => { n++; throw fail(503); }).router;
  await assert.rejects(partial.call({ messages: [], hasPartial: () => true }), /HTTP 503/); assert.equal(n, 1);
});

test('round-robin alterna; aviso de treino aparece uma única vez', async () => {
  const order = [];
  const { router, events } = makeRouter(async a => { order.push(a.model); return { message: { role: 'assistant', content: 'ok' } }; }, { strategy: 'round-robin', providers: [
    { name: 'a', baseUrl: 'https://a.example/v1', model: 'ma', apiKeyEnv: 'A_KEY', trainsOnData: 'yes' },
    { name: 'b', baseUrl: 'https://b.example/v1', model: 'mb', apiKeyEnv: 'B_KEY' }] });
  for (let i = 0; i < 4; i++) await router.call({ messages: [] });
  assert.deepEqual(order, ['ma', 'mb', 'ma', 'mb']);
  assert.equal(events.notices.length, 1); assert.match(events.notices[0], /"a".*treino/);
});

test('completion marca timeout e erro de conexão; 500 só repete com opt-in', async () => {
  const call = (fetchImpl, extra = {}) => completion({ baseUrl: 'https://x.example/v1', apiKey: 'k', model: 'm', messages: [], tools: [], fetchImpl, timeoutMs: 1000, ...extra });
  await assert.rejects(call(async () => { throw new TypeError('fetch failed'); }), e => e.network === true && !/fetch failed/.test(e.message));
  await assert.rejects(call((url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))), { timeoutMs: 30 }), e => e.timeout === true);
  let n = 0;
  await assert.rejects(call(async () => { n++; return new Response('', { status: 500 }); }, { apiAttempts: 3, retryBaseDelayMs: 0 })); assert.equal(n, 1);
  n = 0;
  const result = await call(async () => { n++; return n === 1 ? new Response('', { status: 500 }) : ok(); }, { apiAttempts: 2, retryBaseDelayMs: 0, retryServerError: true });
  assert.equal(n, 2); assert.equal(result.message.content, 'ok');
  assert.equal(parseArgs(['--retry-500']).retryServerError, true);
  assert.equal(parseArgs([]).retryServerError, false);
});

test('erros de resposta incompatível dizem o que faltou', async () => {
  const call = body => completion({ baseUrl: 'https://x.example/v1', apiKey: 'k', model: 'm', messages: [], tools: [], timeoutMs: 1000,
    fetchImpl: async () => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }) });
  await assert.rejects(call({ choices: [{ message: { role: 'assistant', content: null }, finish_reason: 'stop' }] }), /content nulo.*finish_reason=stop/);
  await assert.rejects(call({ error: { message: 'cota excedida' } }), /HTTP 200 com um objeto de erro \(cota excedida\)/);
  await assert.rejects(call({ choices: [] }), /faltou choices\[0\]/);
  await assert.rejects(call({ choices: [{ message: { role: 'user', content: 'x' }, finish_reason: 'stop' }] }), /papel da mensagem é "user"/);
  await assert.rejects(call(null), /não é um objeto JSON/);
  await assert.rejects(call({ choices: [{ message: { role: 'assistant', content: 'x' }, finish_reason: 'content_filter' }] }), /finish_reason=content_filter/);
  assert.match(describeIncompatible({ choices: [{ finish_reason: 'stop' }] }), /sem message/);
});

async function fakeServer(t, handler) {
  const server = http.createServer(async (req, res) => { let body = ''; for await (const c of req) body += c; handler(req, res, JSON.parse(body)); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/v1`;
}

test('CLI: 429 no primeiro provedor troca para o segundo, audita e não vaza chaves', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-fo-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const hits = { a: 0, b: 0 }, auth = { a: null, b: null };
  const urlA = await fakeServer(t, (req, res) => { hits.a++; auth.a = req.headers.authorization; res.writeHead(429); res.end('{}'); });
  const urlB = await fakeServer(t, (req, res, body) => { hits.b++; auth.b = req.headers.authorization; res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: `respondeu ${body.model}` } }], usage: { total_tokens: 12 } })); });
  const file = path.join(root, 'providers.json');
  await fs.writeFile(file, JSON.stringify({ providers: [
    { name: 'um', baseUrl: urlA, model: 'modelo-um', apiKeyEnv: 'KEY_UM', trainsOnData: 'no' },
    { name: 'dois', baseUrl: urlB, model: 'modelo-dois', apiKeyEnv: 'KEY_DOIS', trainsOnData: 'yes' }] }));
  const env = { ...process.env, KEY_UM: 'segredo-um-123456', KEY_DOIS: 'segredo-dois-654321' };
  delete env.ORUS_API_KEY; delete env.ORUS_MODEL; delete env.OPENAI_API_KEY;
  const { stdout } = await exec(process.execPath, [cli, '--project', root, '--providers', file, '--quota', '10', 'Diga oi'], { env });
  assert.match(stdout, /Provedor "um" falhou \(HTTP 429\)/);
  assert.match(stdout, /Trocando para "dois"/);
  assert.match(stdout, /respondeu modelo-dois/);
  assert.match(stdout, /pode usar seus pedidos e o código enviado para treino/);
  assert.match(stdout, /Resumo do pedido: 1 requisição\(ões\) à API.*1 troca\(s\) de provedor.*dois×1/);
  assert.equal(hits.a, 1); assert.equal(hits.b, 1);
  assert.equal(auth.a, 'Bearer segredo-um-123456'); assert.equal(auth.b, 'Bearer segredo-dois-654321');
  const log = await fs.readFile(path.join(root, '.orus/logs/acoes.jsonl'), 'utf8');
  const rows = log.trim().split('\n').map(l => JSON.parse(l));
  assert.ok(rows.some(r => r.tool === 'provider_switch' && r.args.from === 'um' && r.args.to === 'dois'));
  assert.ok(rows.some(r => r.tool === 'api_call' && r.args.provider === 'dois' && r.result.total_tokens === 12));
  assert.ok(rows.some(r => r.tool === 'request_summary'));
  assert.ok(!log.includes('segredo-um') && !log.includes('segredo-dois') && !stdout.includes('segredo-'));
});

test('CLI: --providers sem nenhuma chave falha com mensagem clara; doctor não exibe chaves', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-fo2-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'p.json');
  await fs.writeFile(file, JSON.stringify(base()));
  const clean = { ...process.env }; for (const k of ['A_KEY', 'B_KEY', 'ORUS_API_KEY', 'ORUS_MODEL', 'OPENAI_API_KEY']) delete clean[k];
  await assert.rejects(exec(process.execPath, [cli, '--project', root, '--providers', file, 'oi'], { env: clean }), e => /nenhum provedor tem chave/.test(e.stderr));
  const { stdout } = await exec(process.execPath, [cli, '--project', root, '--providers', file, '--doctor'], { env: { ...clean, A_KEY: 'segredo-doctor' } });
  assert.match(stdout, /a: https:\/\/a\.example\/v1 \| ma \| chave em A_KEY \(não exibida\)/);
  assert.match(stdout, /b: SEM CHAVE/);
  assert.ok(!stdout.includes('segredo-doctor'));
});
