import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createTools } from '../src/tools.mjs';
import { createQuestionHandler } from '../src/question.mjs';
import { createRuntime, EmergencyStop } from '../src/runtime.mjs';
import { runTask } from '../src/agent.mjs';
const exec = promisify(execFile);
const CLI = new URL('../bin/orus.mjs', import.meta.url).pathname;
const args = { header: 'Implementação', question: 'Qual formato?', choices: [{ label: 'JSON' }, { label: 'Texto' }] };
const call = (name, value, id = name) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(value) } });
async function fixture(t) { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-question-')); t.after(() => fs.rm(root, { recursive: true, force: true })); return root; }

test('question retorna resposta como tool output sem autorizar escrita/processo nem mudar modo', async t => {
  const root = await fixture(t); let approvals = 0;
  const tools = await createTools({ root, askQuestion: createQuestionHandler({ interactive: true, ask: async () => 'sim' }), approve: async () => { approvals++; return false; } });
  let requests = 0;
  const result = await runTask({ prompt: 'esclareça', tools, onText: () => {}, request: async messages => {
    requests++;
    if (requests === 1) return { message: { role: 'assistant', content: null, tool_calls: [call('question', args), call('write_file', { path: 'bad', content: 'bad' }), call('run_command', { command: 'touch bad' })] } };
    const outputs = messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
    assert.equal(outputs[0].answer, 'sim'); assert.equal(outputs[0].answered, true);
    assert.ok(outputs[1].cancelled); assert.ok(outputs[2].cancelled);
    return { message: { role: 'assistant', content: 'Sem alteração autorizada' } };
  } });
  assert.equal(requests, 2); assert.equal(approvals, 2); assert.equal(tools.mode, 'build');
  assert.match(result.text, /Sem alteração/); await assert.rejects(fs.stat(path.join(root, 'bad')), { code: 'ENOENT' });
});

test('question respeita deny e ask separado mesmo auto; plan/read-only nunca ganha ações', async t => {
  const root = await fixture(t); let asked = 0, approved = 0;
  const askQuestion = createQuestionHandler({ interactive: true, ask: async () => { asked++; return '1'; } });
  for (const readOnly of [true, false]) {
    const denied = await createTools({ root, readOnly, permissionPolicy: { version: 1, tools: { question: 'deny' } }, askQuestion });
    assert.ok(!denied.definitions.some(d => d.function.name === 'question'));
    await assert.rejects(denied.execute('question', args), /negada pela política/);
  }
  const tools = await createTools({ root, mode: 'plan', approvalMode: 'automatic', approve: async () => true, permissionPolicy: { version: 1, tools: { question: 'ask' } }, controlApprove: async () => { approved++; return approved > 1; }, askQuestion });
  assert.equal((await tools.execute('question', args)).cancelled, true); assert.equal(asked, 0);
  assert.equal((await tools.execute('question', args)).selected, 'JSON'); assert.equal(asked, 1); assert.equal(tools.mode, 'plan');
  await assert.rejects(tools.execute('write_file', { path: 'bad', content: 'bad' }), /somente leitura/);
});

test('auditoria só contém metadados: nem pergunta, escolhas, resposta ou erro arbitrário', async t => {
  const root = await fixture(t), secret = 'unknown-user-answer-very-private';
  const rt = await createRuntime({ root }), audit = [];
  const tools = await createTools({ root, askQuestion: async () => ({ answered: true, answer: secret, selected: secret }), audit: async row => { audit.push(row); await rt.log(row); } });
  const result = await tools.execute('question', { header: secret, question: secret, choices: [{ label: secret }] });
  assert.equal(result.answer, secret); assert.ok(!JSON.stringify(audit).includes(secret));
  await rt.log({ tool: 'question', args: { header: secret }, result: { answer: secret, selected: secret, error: secret, answered: true } });
  assert.ok(!(await fs.readFile(path.join(root, '.orus/logs/acoes.jsonl'), 'utf8')).includes(secret));
});

test('PARAR durante question interrompe agente e bloqueia ferramenta seguinte', async t => {
  const root = await fixture(t), rt = await createRuntime({ root }); let requested = 0;
  const tools = await createTools({ root, checkStop: rt.checkStop, audit: rt.log, approve: async () => true, askQuestion: createQuestionHandler({ interactive: true, checkStop: rt.checkStop, ask: (_prompt, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    setTimeout(() => fs.writeFile(path.join(root, '.orus/PARAR'), 'stop').catch(reject), 20);
  }) }) });
  await assert.rejects(runTask({ prompt: 'pare', tools, checkStop: rt.checkStop, onText: () => {}, request: async () => { requested++; return { message: { role: 'assistant', content: null, tool_calls: [call('question', args), call('write_file', { path: 'bad', content: 'bad' })] } }; } }), EmergencyStop);
  assert.equal(requested, 1); await assert.rejects(fs.stat(path.join(root, 'bad')), { code: 'ENOENT' });
});

test('CLI sem TTY devolve inputRequired ao modelo sem ler pipe ou inventar resposta, mesmo --auto', async t => {
  const root = await fixture(t); let requests = 0, failure;
  const server = http.createServer(async (req, res) => {
    try {
      let raw = ''; for await (const c of req) raw += c;
      const payload = JSON.parse(raw); requests++;
      let message;
      if (requests === 1) message = { role: 'assistant', content: null, tool_calls: [call('question', args)] };
      else { const result = JSON.parse(payload.messages.find(m => m.role === 'tool').content); assert.equal(result.inputRequired, true); assert.equal(result.answered, false); assert.equal(result.answer, undefined); message = { role: 'assistant', content: 'Preciso de entrada do usuário.' }; }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ finish_reason: requests === 1 ? 'tool_calls' : 'stop', message }] }));
    } catch (e) { failure = e; res.writeHead(500); res.end('{}'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise(resolve => server.close(resolve)));
  const { stdout } = await exec(process.execPath, [CLI, '--project', root, '--auto', '--no-project-context', 'esclareça'], { timeout: 10000, env: { ...process.env, ORUS_API_KEY: 'fake-question-key', ORUS_MODEL: 'mock', ORUS_BASE_URL: `http://127.0.0.1:${server.address().port}/v1` } });
  if (failure) throw failure; assert.equal(requests, 2); assert.match(stdout, /Preciso de entrada/);
});

test('entrada indisponível prevalece sobre espera humana: ask retorna inputRequired sem callback', async t => {
  const root = await fixture(t); let asked = 0, approvals = 0;
  const tools = await createTools({ root, questionInputAvailable: false, permissionPolicy: { version: 1, tools: { question: 'ask' } }, askQuestion: async () => { asked++; return { answer: 'não deve ocorrer' }; }, controlApprove: async () => { approvals++; return true; } });
  const result = await tools.execute('question', args);
  assert.equal(result.inputRequired, true); assert.equal(result.answered, false); assert.equal(asked, 0); assert.equal(approvals, 0);
  assert.match((await tools.execute('question', { header: '', question: 'q' })).error, /header/);
});
