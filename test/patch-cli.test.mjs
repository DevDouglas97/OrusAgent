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
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const answer = content => ({ finish_reason: 'stop', message: { role: 'assistant', content } });

test('--auto solicita preview, mas apply_patch sem TTY é negado e nenhum byte muda', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-patch-cli-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'target.txt'), 'before\n');
  let requests = 0, failure;
  const server = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks)); requests++;
      let response;
      if (requests === 1) response = { finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [call('preview', 'preview_patch', { patch: '*** Begin Patch\n*** Update File: target.txt\n@@\n-before\n+after\n*** End Patch\n' })] } };
      else if (requests === 2) response = { finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [call('apply', 'apply_patch', { preview_id: JSON.parse(payload.messages.find(m => m.role === 'tool' && m.tool_call_id === 'preview').content).preview_id, path: 'target.txt' })] } };
      else response = answer('Fluxo concluído.');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [response], usage: { total_tokens: 1 } }));
    } catch (error) { failure = error; res.writeHead(500); res.end('{}'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { stdout } = await exec(NODE, [CLI, '--project', root, '--auto', 'atualize target'], {
    cwd: root, timeout: 20_000,
    env: { ...process.env, ORUS_API_KEY: 'local-fake-key', ORUS_MODEL: 'mock-model', ORUS_BASE_URL: `http://127.0.0.1:${server.address().port}/v1` },
  });
  if (failure) throw failure;
  assert.equal(requests, 3);
  assert.equal(await fs.readFile(path.join(root, 'target.txt'), 'utf8'), 'before\n');
  assert.match(stdout, /Negado: confirmação exige terminal interativo|cancelled/i);
  assert.match(stdout, /Fluxo concluído/);
});
