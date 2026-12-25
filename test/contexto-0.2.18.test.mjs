import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { capToolContent, compactMessages } from '../src/context.mjs';
import { runTask } from '../src/agent.mjs';
import { createTools } from '../src/tools.mjs';
import { parseProviders, resolveProviders, createProviderRouter } from '../src/providers.mjs';
import { createRequestSummary } from '../src/summary.mjs';
import { parseArgs } from '../src/config.mjs';

const call = (id, name, args) => ({ id: String(id), type: 'function', function: { name, arguments: JSON.stringify(args) } });
async function fixture(t, files = { 'a.txt': 'conteúdo\n' }) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-0218-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const [n, c] of Object.entries(files)) await fs.writeFile(path.join(root, n), c);
  const tools = await createTools({ root, approve: async () => true, controlApprove: async () => true });
  return { root, tools };
}

test('teto por resultado e compactação mantêm pareamento', () => {
  assert.ok(capToolContent('x'.repeat(50000)).length <= 20100);
  const messages = Array.from({ length: 8 }, (_, i) => ({ role: 'tool', tool_call_id: String(i), content: JSON.stringify({ path: 'a', content: 'y'.repeat(2000) }) }));
  assert.equal(compactMessages(messages, 4), 4);
  assert.ok(messages[0].content.length < 500);
  assert.ok(messages[7].content.length > 2000);
});

test('leitura repetida idêntica vira stub; após escrita volta integral', async t => {
  const f = await fixture(t);
  const seen = [];
  let step = 0;
  const result = await runTask({ prompt: 'leia', tools: f.tools, onText() {}, request: async messages => {
    seen.push(messages.filter(m => m.role === 'tool').map(m => m.content));
    step++;
    if (step <= 2) return { message: { role: 'assistant', content: null, tool_calls: [call(step, 'read_file', { path: 'a.txt' })] } };
    if (step === 3) return { message: { role: 'assistant', content: null, tool_calls: [call(3, 'write_file', { path: 'b.txt', content: 'novo\n' })] } };
    if (step === 4) return { message: { role: 'assistant', content: null, tool_calls: [call(4, 'read_file', { path: 'a.txt' })] } };
    return { message: { role: 'assistant', content: 'fim' } };
  } });
  assert.match(seen[2][1], /unchanged/);
  assert.match(seen[4][3], /conteúdo/);
  assert.equal(result.status, 'reported');
});

test('orçamento de tokens encerra sem nova requisição', async t => {
  const f = await fixture(t);
  let requests = 0;
  await assert.rejects(runTask({ prompt: 'x', tools: f.tools, tokenBudget: 100, onText() {}, request: async () => {
    requests++;
    return { message: { role: 'assistant', content: null, tool_calls: [call(requests, 'read_file', { path: 'a.txt' })] }, usage: { total_tokens: 60 } };
  } }), e => e.name === 'TokenBudgetError');
  assert.equal(requests, 2);
});

test('freio de erros repetidos interrompe em 3', async t => {
  const f = await fixture(t);
  let step = 0;
  await assert.rejects(runTask({ prompt: 'x', tools: f.tools, onText() {}, request: async () => ({ message: { role: 'assistant', content: null, tool_calls: [call(++step, 'read_file', { path: 'nao-existe.txt' })] } }) }), /Erros de ferramenta repetidos/);
  assert.equal(step, 3);
});

test('reserva de rodadas restringe ferramentas após escrita não verificada', async t => {
  const f = await fixture(t, { 'a.js': 'const x = 1;\n' });
  const defsSeen = [];
  let step = 0;
  await runTask({ prompt: 'x', tools: f.tools, maxSteps: 6, onText() {}, request: async (messages, definitions) => {
    defsSeen.push(definitions.map(d => d.function.name));
    step++;
    if (step === 1) return { message: { role: 'assistant', content: null, tool_calls: [call(1, 'write_file', { path: 'a.js', content: 'const x = 2;\n' })] } };
    if (step < 6) return { message: { role: 'assistant', content: null, tool_calls: [call(step, 'list_files', {})] } };
    return { message: { role: 'assistant', content: 'fim' } };
  } });
  assert.ok(defsSeen[0].includes('write_file'));
  assert.ok(!defsSeen.at(-2).includes('write_file'));
  assert.ok(defsSeen.at(-2).includes('run_tests'));
});

function routerWith(complete, extra = {}) {
  const config = resolveProviders(parseProviders(JSON.stringify({ providers: [
    { name: 'a', baseUrl: 'https://a.example/v1', model: 'ma', apiKeyEnv: 'A_KEY' },
    { name: 'b', baseUrl: 'https://b.example/v1', model: 'mb', apiKeyEnv: 'B_KEY' },
  ] })), { A_KEY: 'ka', B_KEY: 'kb' });
  return createProviderRouter({ config, complete, ...extra });
}
const fail = (status, extra = {}) => Object.assign(new Error(`HTTP ${status}`), { httpStatus: status, ...extra });

test('403 troca para o próximo com pausa longa; todos auth param como configuração', async () => {
  const notices = [];
  const router = routerWith(async a => { if (a.model === 'ma') throw fail(403); return { message: { role: 'assistant', content: 'ok' } }; }, { onNotice: t => notices.push(t) });
  const result = await router.call({ messages: [] });
  assert.equal(result.provider, 'b');
  assert.match(notices.join(' '), /pausa longa de 1800 s/);
  const all = routerWith(async () => { throw fail(401); });
  await assert.rejects(all.call({ messages: [] }), /erro de autenticação\/configuração/);
});

test('Retry-After manda no cooldown e cooldown persiste via callback', async () => {
  const saved = [];
  let clock = 0;
  const router = routerWith(async a => { if (a.model === 'ma') throw fail(429, { retryAfterSeconds: 600 }); return { message: { role: 'assistant', content: 'ok' } }; },
    { now: () => clock, onCooldownChange: c => saved.push(c) });
  await router.call({ messages: [] });
  assert.equal(saved.at(-1).a, 600000);
  const restored = routerWith(async a => ({ message: { role: 'assistant', content: a.model } }), { now: () => clock, initialCooldowns: saved.at(-1) });
  assert.equal((await restored.call({ messages: [] })).provider, 'b');
});

test('cota conta tentativas e resumo separa prompt/resposta; --token-budget parseia', async () => {
  let attempts = 0;
  const router = routerWith(async a => { if (a.model === 'ma') throw fail(429); return { message: { role: 'assistant', content: 'ok' }, usage: { total_tokens: 10, prompt_tokens: 8, completion_tokens: 2 } }; },
    { onAttempt: () => attempts++ });
  const result = await router.call({ messages: [] });
  assert.equal(attempts, 2);
  const summary = createRequestSummary();
  summary.api({ usage: result.usage, provider: 'b' });
  assert.match(summary.text(), /prompt 8 \+ resposta 2/);
  assert.equal(parseArgs(['--token-budget', '5000']).tokenBudget, 5000);
  assert.throws(() => parseArgs(['--token-budget', '-1']), /token-budget/);
});
