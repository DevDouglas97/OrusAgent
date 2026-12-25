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
const NODE = process.execPath;
const CLI = fileURLToPath(new URL('../bin/orus.mjs', import.meta.url));
const baseEnv = () => ({ ...process.env, ORUS_API_KEY: '', OPENAI_API_KEY: '', ORUS_MODEL: '', OPENAI_MODEL: '', ORUS_BASE_URL: 'https://example.invalid/v1' });
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-workflow-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
async function mockApi(t, responder) {
  let requests = 0, failure;
  const server = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      let body = ''; for await (const chunk of req) body += chunk;
      const payload = JSON.parse(body); requests++;
      const output = await responder(payload, requests);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ finish_reason: output.finish ?? 'stop', message: output.message }], usage: { total_tokens: 1 } }));
    } catch (e) { failure = e; res.writeHead(500); res.end('{}'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, get requests() { return requests; }, check() { if (failure) throw failure; } };
}
const run = (root, api, args, opts = {}) => {
  const { env = {}, ...execOptions } = opts;
  return exec(NODE, [CLI, '--project', root, ...args], {
    cwd: root, timeout: 15000, ...execOptions,
    env: { ...baseEnv(), ORUS_API_KEY: 'fake-key-known', ORUS_MODEL: 'mock-model', ...(api ? { ORUS_BASE_URL: api.url } : {}), ...env },
  });
};
const answer = content => ({ message: { role: 'assistant', content } });

test('plan publica oito ferramentas; pedidos maliciosos para escrita/processos são ferramentas indisponíveis, inclusive --auto', async t => {
  const root = await fixture(t);
  const api = await mockApi(t, (payload, n) => {
    assert.equal(payload.tools.length, 9);
    assert.ok(!payload.tools.some(x => /write|run_tests|run_command/.test(x.function.name)));
    if (n === 1) return { finish: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: ['write_file','run_tests','run_command'].map(name => ({ id: name, type: 'function', function: { name, arguments: JSON.stringify({ path: 'forbidden.txt', command: 'touch forbidden.txt' }) } })) } };
    assert.equal(payload.messages.filter(m => m.role === 'tool').length, 3);
    return answer('Plano sem ações.');
  });
  const { stdout } = await run(root, api, ['--mode', 'plan', '--auto', 'planeje'], { env: { } }).catch(async e => { throw e; });
  api.check(); assert.equal(api.requests, 2); assert.match(stdout, /Plano sem ações/);
  await assert.rejects(fs.stat(path.join(root, 'forbidden.txt')), { code: 'ENOENT' });
});

test('sessões opt-in, save de mensagens/resultados, resume reenvia histórico e sessão nova recebe ID distinto', async t => {
  const root = await fixture(t);
  const first = await mockApi(t, () => answer('resposta inicial'));
  await run(root, first, ['primeiro pedido']); first.check();
  await assert.rejects(fs.stat(path.join(root, '.orus', 'sessions')), { code: 'ENOENT' });
  const api = await mockApi(t, (payload, n) => {
    if (n === 1) return answer('resposta inicial');
    const prior = payload.messages.filter(m => m.role === 'user' || m.role === 'assistant');
    if (n === 2) { assert.ok(prior.some(m => m.content === 'primeiro pedido')); assert.ok(prior.some(m => m.content === 'resposta inicial')); return answer('resposta retomada'); }
    return answer('nova conversa');
  });
  await run(root, api, ['--sessions', 'primeiro pedido']);
  const id = (await fs.readdir(path.join(root, '.orus/sessions')))[0].replace(/\.json$/, '');
  assert.match(id, /^[0-9a-f-]{36}$/i);
  const files = await fs.readdir(path.join(root, '.orus/sessions')); assert.equal(files.length, 1);
  const saved = JSON.parse(await fs.readFile(path.join(root, '.orus/sessions', files[0]), 'utf8'));
  assert.ok(saved.messages.some(m => m.role === 'assistant' && m.content === 'resposta inicial'));
  await run(root, api, ['--resume', id, 'continuação']);
  const { stdout: newOut } = await run(root, api, ['--new-session', 'separado']);
  const newId = newOut.match(/Sessão: ([0-9a-f-]{36})/i)?.[1]; assert.ok(newId); assert.notEqual(newId, id);
  api.check(); assert.equal(api.requests, 3);
});

test('list sessions é offline, init sem TTY não grava mesmo com auto; init existente recusa', async t => {
  const root = await fixture(t);
  const listed = await run(root, null, ['--list-sessions']); assert.deepEqual(JSON.parse(listed.stdout), []);
  const init = await run(root, null, ['--init', '--auto']); assert.match(init.stdout, /Negado|prévia|nenhum arquivo/i);
  assert.deepEqual(await fs.readdir(root), []);
  await fs.writeFile(path.join(root, 'ORUS.md'), 'existente');
  await assert.rejects(run(root, null, ['--init']), /ORUS\.md|já existe/i);
  assert.equal(await fs.readFile(path.join(root, 'ORUS.md'), 'utf8'), 'existente');
});

test('redação de segredo em conteúdo persistido e saída; resume não restaura build; read-only não pode trocar modo', async t => {
  const root = await fixture(t);
  const api = await mockApi(t, (payload, n) => {
    if (n === 1) return answer('segredo fake-key-known jamais expor');
    assert.match(payload.messages[0].content, /somente leitura/i);
    assert.equal(payload.tools.length, 9);
    return answer('histórico retomado');
  });
  const { stdout } = await run(root, api, ['--sessions', '--read-only', 'fake-key-known contexto']);
  assert.equal(stdout.includes('fake-key-known'), false);
  const id = stdout.match(/Sessão: ([0-9a-f-]{36})/i)?.[1]; assert.ok(id);
  const saved = JSON.parse(await fs.readFile(path.join(root, '.orus/sessions', `${id}.json`), 'utf8'));
  assert.equal(JSON.stringify(saved).includes('fake-key-known'), false);
  await run(root, api, ['--resume', id, '--mode', 'plan', 'continuar em planejamento']);
  assert.equal(api.requests, 2);
  await assert.rejects(run(root, api, ['--resume', id, '--read-only', '/mode build']), /--read-only é permanente/i);
  api.check();
});

test('comandos locais /mode e /session não chamam API; argumentos inválidos e ciclo não relaxam salvaguardas', async t => {
  const root = await fixture(t);
  const api = await mockApi(t, () => answer('não deveria'));
  await run(root, api, ['/mode build']);
  const sessionList = await run(root, api, ['--sessions', '/session list']);
  assert.match(sessionList.stdout, /"messageCount"\s*:\s*0/);
  assert.equal(api.requests, 0);
  for (const args of [['--unknown'], ['--mode','unsafe'], ['--ciclo','300','--tarefa-arquivo','task.txt','--sessions'], ['--ciclo','300','--tarefa-arquivo','task.txt','--mode','plan']]) assert.throws(() => parseArgs(args, {}, root));
  assert.equal(parseArgs(['--read-only','--mode','plan'], {}, root).readOnly, true);
});


test('catálogo offline respeita plan sem gravar estado e init redige segredos da prévia', async t => {
  const root = await fixture(t);
  const { stdout } = await run(root, null, ['--tools', '--mode', 'plan']);
  assert.equal(JSON.parse(stdout).tools.length, 9);
  assert.equal(JSON.parse(stdout).readOnly, true);
  assert.deepEqual(await fs.readdir(root), []);
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'fake-key-known', scripts: { 'fake-key-known': 'nunca copiar comando' } }));
  const init = await run(root, null, ['--init']);
  assert.equal(init.stdout.includes('fake-key-known'), false);
  assert.equal(init.stdout.includes('nunca copiar comando'), false);
  assert.match(init.stdout, /REDACTED/);
  assert.deepEqual(await fs.readdir(root), ['package.json']);
});

test('resultados completos de ferramentas são persistidos e retomados sem restaurar permissões', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'sample.txt'), 'texto do projeto');
  const api = await mockApi(t, (payload, n) => {
    if (n === 1) return { finish: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'read-saved', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'sample.txt' }) } }] } };
    const result = payload.messages.find(m => m.role === 'tool' && m.tool_call_id === 'read-saved');
    assert.equal(JSON.parse(result.content).content, 'texto do projeto');
    if (n === 3) { assert.equal(payload.tools.length, 9); assert.match(payload.messages[0].content, /Modo PLAN/); }
    return answer('Leitura confirmada.');
  });
  const { stdout } = await run(root, api, ['--sessions', 'Leia sample.txt']);
  const id = stdout.match(/Sessão: ([0-9a-f-]{36})/i)[1];
  const saved = JSON.parse(await fs.readFile(path.join(root, '.orus/sessions', `${id}.json`), 'utf8'));
  assert.equal(saved.messages.length, 4);
  assert.equal(saved.messages[2].role, 'tool');
  assert.equal(Object.hasOwn(saved, 'mode'), false);
  await run(root, api, ['--resume', id, '--mode', 'plan', 'Revise o histórico']);
  api.check(); assert.equal(api.requests, 3);
});
