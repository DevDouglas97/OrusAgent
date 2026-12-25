import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTools } from '../src/tools.mjs';
import { runTask } from '../src/agent.mjs';
import { loadProjectContext, INSTRUCTION_FILE_LIMIT } from '../src/project-context.mjs';
import { parseArgs } from '../src/config.mjs';

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-context-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, tools: await createTools({ root, readOnly: true }) };
}
test('contexto ausente não cria arquivos; desativado não lê ferramentas', async t => {
  const { root, tools } = await setup(t);
  assert.deepEqual((await loadProjectContext({ tools })).files, []);
  assert.deepEqual(await fs.readdir(root), []);
  const result = await loadProjectContext({ tools: { execute() { throw new Error('não ler'); } }, enabled: false });
  assert.equal(result.disabled, true); assert.equal(result.text, '');
  assert.equal(parseArgs(['--no-project-context'], {}, root).projectContext, false);
});
test('lê apenas raiz em ordem determinística, sanitiza e recarrega', async t => {
  const { root, tools } = await setup(t);
  await fs.writeFile(path.join(root, 'ORUS.md'), 'Teste fake-secret');
  await fs.writeFile(path.join(root, 'AGENTS.md'), 'Padrões locais');
  await fs.mkdir(path.join(root, 'sub'));
  await fs.writeFile(path.join(root, 'sub/AGENTS.md'), 'não carregar');
  const ctx = await loadProjectContext({ tools, sanitize: text => text.replace('fake-secret', '[REMOVIDO]') });
  assert.deepEqual(ctx.files.map(f => f.name), ['ORUS.md', 'AGENTS.md']);
  assert.match(ctx.text, /NÃO CONFIÁVEL/); assert.match(ctx.text, /REMOVIDO/);
  assert.doesNotMatch(ctx.text, /fake-secret|não carregar/);
  await fs.writeFile(path.join(root, 'ORUS.md'), 'alterado');
  assert.match((await loadProjectContext({ tools })).text, /alterado/);
});
test('symlinks, hardlinks, UTF-8 inválido e binário interrompem contexto', async t => {
  const { root, tools } = await setup(t);
  await fs.writeFile(path.join(root, 'source'), 'não vazar');
  await fs.symlink(path.join(root, 'source'), path.join(root, 'ORUS.md'));
  await assert.rejects(loadProjectContext({ tools }), /simbólicos/);
  await fs.unlink(path.join(root, 'ORUS.md'));
  await fs.link(path.join(root, 'source'), path.join(root, 'ORUS.md'));
  await assert.rejects(loadProjectContext({ tools }), /hard links/);
  await fs.unlink(path.join(root, 'ORUS.md'));
  for (const data of [Buffer.from([0xc3, 0x28]), Buffer.from([0])]) {
    await fs.writeFile(path.join(root, 'ORUS.md'), data);
    await assert.rejects(loadProjectContext({ tools }), /UTF-8|binário/);
  }
});
test('limites são em bytes, sem truncar silenciosamente', async t => {
  const { root, tools } = await setup(t);
  await fs.writeFile(path.join(root, 'ORUS.md'), 'é'.repeat(INSTRUCTION_FILE_LIMIT / 2));
  assert.equal((await loadProjectContext({ tools })).bytes, INSTRUCTION_FILE_LIMIT);
  await fs.appendFile(path.join(root, 'ORUS.md'), 'x');
  await assert.rejects(loadProjectContext({ tools }), /32 KiB/);
  await fs.writeFile(path.join(root, 'ORUS.md'), 'x'.repeat(INSTRUCTION_FILE_LIMIT));
  await fs.writeFile(path.join(root, 'AGENTS.md'), 'x'.repeat(16 * 1024 + 1));
  await assert.rejects(loadProjectContext({ tools }), /48 KiB/);
});
test('erros de política, recusa e PARAR nunca são ignorados como arquivo ausente', async () => {
  for (const error of [new Error('denied'), Object.assign(new Error('PARAR'), { name: 'EmergencyStop' })]) {
    await assert.rejects(loadProjectContext({ tools: { execute: async () => { throw error; } } }), e => e === error);
  }
  await assert.rejects(loadProjectContext({ tools: { execute: async () => ({ cancelled: true }) } }), /não autorizado/);
});
test('contexto é mensagem user efêmera, não system nem histórico persistido', async () => {
  const calls = [];
  const tools = { definitions: [], execute: async () => ({}) };
  const first = await runTask({ prompt: 'pedido', projectContext: 'contexto novo fake-secret', tools,
    sanitize: value => typeof value === 'string' ? value.replace('fake-secret', 'redacted') : value,
    onText: () => {}, request: async messages => { calls.push(structuredClone(messages)); return { message: { role: 'assistant', content: 'feito' } }; } });
  assert.equal(calls[0][1].role, 'user'); assert.equal(calls[0][1].content, 'contexto novo redacted');
  assert.doesNotMatch(calls[0][0].content, /contexto novo/);
  assert.deepEqual(first.messages.map(m => m.content), ['pedido', 'feito']);
  await runTask({ prompt: 'seguinte', projectContext: 'contexto atualizado', history: first.messages, tools, onText: () => {}, request: async messages => {
    assert.equal(messages.filter(m => m.content === 'contexto atualizado').length, 1);
    assert.ok(!messages.some(m => String(m.content).includes('contexto novo')));
    assert.equal(messages.at(-1).content, 'seguinte');
    return { message: { role: 'assistant', content: 'ok' } };
  } });
});
