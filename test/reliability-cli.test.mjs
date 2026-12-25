import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const NODE = process.execPath;
const CLI = fileURLToPath(new URL('../bin/orus.mjs', import.meta.url));
const BAD_PATCH = '*** Begin Patch\n*** Update File: README.md\n@@\n-linha inventada\n+linha nova\n*** End Patch';
const call = (id, name, args) => ({ id: String(id), type: 'function', function: { name, arguments: JSON.stringify(args) } });
const answer = content => ({ finish_reason: 'stop', message: { role: 'assistant', content } });

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-reliability-cli-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'README.md'), 'linha real\n');
  return root;
}

async function mockApi(t, { stream = false, repeated = false } = {}) {
  let requests = 0, failure;
  const server = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks));
      assert.equal(payload.model, 'reliability-test-model');
      assert.equal(payload.stream, stream);
      requests++;
      const msg = requests === 1 || repeated
        ? { finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [call(`bad-${requests}`, 'preview_patch', { patch: repeated ? BAD_PATCH.replace('inventada', `ausente${requests}`) : BAD_PATCH })] } }
        : answer('Tudo concluído.');
      if (!stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [msg], usage: { total_tokens: 1 } }));
        return;
      }
      const choice = { ...msg, index: 0 };
      const delta = msg.message.tool_calls
        ? { role: 'assistant', content: null, tool_calls: msg.message.tool_calls.map((c, index) => ({ index, id: c.id, type: 'function', function: { name: c.function.name, arguments: c.function.arguments } })) }
        : { role: 'assistant', content: msg.message.content };
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: choice.finish_reason }] })}\n\ndata: [DONE]\n\n`);
    } catch (error) { failure = error; if (!res.headersSent) res.writeHead(500); res.end('{}'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, get requests() { return requests; }, check() { if (failure) throw failure; } };
}

async function run(root, api, args) {
  try {
    const result = await exec(NODE, [CLI, '--project', root, ...args], {
      cwd: root, timeout: 20000,
      env: { ...process.env, ORUS_API_KEY: 'synthetic-local-test-key', OPENAI_API_KEY: '', ORUS_MODEL: 'reliability-test-model', OPENAI_MODEL: '', ORUS_BASE_URL: api.url },
    });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    if (typeof error.code !== 'number') throw error;
    return { code: error.code, stdout: error.stdout ?? '', stderr: error.stderr ?? '' };
  }
}

for (const [name, args, streaming] of [
  ['JSON/no-stream', ['--no-stream', 'Corrija o README'], false],
  ['SSE --stream', ['--stream', 'Corrija o README'], true],
]) {
  test(`${name}: narrativa falsa após preview_patch inválido não é resposta confirmada`, async t => {
    const root = await fixture(t);
    const api = await mockApi(t, { stream: streaming });
    const result = await run(root, api, args);
    api.check();
    const output = result.stdout + result.stderr;
    assert.equal(api.requests, 2);
    assert.equal(result.code, 1);
    assert.match(output, /Pedido incompleto/);
    assert.match(output, /REGISTRO LOCAL/);
    assert.match(output, /Arquivos com escrita confirmada: nenhum/);
    assert.match(output, /Recuperação de patch ainda pendente/);
    // SSE pode exibir texto como prévia explícita, mas nunca deve encerrá-lo como resposta confirmada.
    assert.doesNotMatch(output, /^Tudo concluído\.$/m);
    assert.equal(await fs.readFile(path.join(root, 'README.md'), 'utf8'), 'linha real\n');
    assert.deepEqual((await fs.readdir(root)).filter(name => name !== '.orus').sort(), ['README.md']);
  });
}

test('--stream encerra loop de prévias inválidas na terceira tentativa, sem escrever', async t => {
  const root = await fixture(t);
  const api = await mockApi(t, { stream: true, repeated: true });
  const result = await run(root, api, ['--stream', 'Corrija o README']);
  api.check();
  const output = result.stdout + result.stderr;
  assert.equal(api.requests, 3);
  assert.equal(result.code, 1);
  assert.match(output, /Ciclo de patch interrompido/);
  assert.match(output, /REGISTRO LOCAL/);
  assert.match(output, /não declarar conclusão/);
  assert.equal(await fs.readFile(path.join(root, 'README.md'), 'utf8'), 'linha real\n');
  assert.deepEqual((await fs.readdir(root)).filter(name => name !== '.orus').sort(), ['README.md']);
});
