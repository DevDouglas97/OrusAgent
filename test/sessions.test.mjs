import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, lstat, chmod, symlink, link, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSessionStore } from '../src/sessions.mjs';

async function fixture(options = {}) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'orus-sessions-'));
  const root = path.join(base, 'project'); await mkdir(root);
  return { base, root, store: createSessionStore({ root, ...options }), cleanup: () => rm(base, { recursive: true, force: true }) };
}

test('list/load não criam diretórios; save cria, lista metadados e retoma sem expor conteúdo', async t => {
  const f = await fixture(); t.after(f.cleanup);
  const session = await f.store.newSession();
  assert.deepEqual(session.messages, []);
  assert.deepEqual(await f.store.list(), []);
  assert.equal(await f.store.load(session.id), null);
  assert.equal(await lstat(path.join(f.root, '.orus')).catch(() => null), null);
  session.messages.push({ role: 'user', content: 'segredo' }, { role: 'assistant', content: 'resposta' });
  const saved = await f.store.save(session);
  assert.equal(saved.root, await realpath(f.root));
  const dir = path.join(f.root, '.orus', 'sessions');
  assert.equal((await lstat(dir)).mode & 0o777, 0o700);
  assert.equal((await lstat(path.join(dir, `${session.id}.json`))).mode & 0o777, 0o600);
  assert.deepEqual(await f.store.load(session.id), { ...session, root: await realpath(f.root), updatedAt: (await f.store.load(session.id)).updatedAt });
  assert.deepEqual(await f.store.list(), [{ id: session.id, createdAt: session.createdAt, updatedAt: (await f.store.load(session.id)).updatedAt, messageCount: 2 }]);
  assert.equal(JSON.stringify(await f.store.list()).includes('segredo'), false);
});

test('isolamento de projeto e sanitização síncrona antes de persistir', async t => {
  const f = await fixture({ sanitize: value => ({ ...value, messages: value.messages.map(m => ({ ...m, content: typeof m.content === 'string' ? m.content.replace(/senha/g, '[redigido]') : m.content })) }) });
  const other = await fixture(); t.after(async () => { await f.cleanup(); await other.cleanup(); });
  const s = await f.store.newSession(); s.messages = [{ role: 'user', content: 'minha senha' }];
  await f.store.save(s);
  assert.match((await readFile(path.join(f.root, '.orus', 'sessions', `${s.id}.json`), 'utf8')), /\[redigido\]/);
  assert.doesNotMatch(await readFile(path.join(f.root, '.orus', 'sessions', `${s.id}.json`), 'utf8'), /minha senha/);
  const otherDir = path.join(other.root, '.orus', 'sessions'); await mkdir(otherDir, { recursive: true, mode: 0o700 });
  await writeFile(path.join(otherDir, `${s.id}.json`), await readFile(path.join(f.root, '.orus', 'sessions', `${s.id}.json`)), { mode: 0o600 });
  await assert.rejects(other.store.load(s.id), /outro projeto/);
  await assert.rejects(other.store.save({ ...s, root: await realpath(f.root) }), /outro projeto/);
});

test('rejeita IDs, mensagens inválidas, system, chamadas pendentes/correlacionamento inválido e tamanho excessivo', async t => {
  const f = await fixture(); t.after(f.cleanup);
  await assert.rejects(f.store.load('../x'), /ID/);
  const s = await f.store.newSession(); s.messages = [{ role: 'system', content: 'não' }];
  await assert.rejects(f.store.save(s), /system/);
  s.messages = [{ role: 'user', content: 1 }]; await assert.rejects(f.store.save(s), /content/);
  s.messages = [{ role: 'user', content: 'ok', arbitrary: true }]; await assert.rejects(f.store.save(s), /extras/);
  s.messages = [{ role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'x', arguments: '{}' } }] }];
  await assert.rejects(f.store.save(s), /pendente/);
  s.messages.push({ role: 'tool', content: null, tool_call_id: 'wrong' }); await assert.rejects(f.store.save(s), /correspondente/);
  s.messages = [{ role: 'user', content: 'x'.repeat(1024 * 1024) }];
  await assert.rejects(f.store.save(s), /1 MiB/);
  assert.deepEqual(await f.store.list(), []);
});

test('rejeita symlink e hardlink como arquivo de sessão e symlink em .orus', async t => {
  const f = await fixture(); t.after(f.cleanup);
  const s = await f.store.newSession(); await f.store.save(s);
  const dir = path.join(f.root, '.orus', 'sessions');
  const target = path.join(f.base, 'target'); await writeFile(target, '{}', { mode: 0o600 });
  const targetId = (await f.store.newSession()).id;
  await symlink(target, path.join(dir, `${targetId}.json`));
  await assert.rejects(f.store.load(targetId), /inseguro/);
  const hardId = (await f.store.newSession()).id;
  await link(path.join(dir, `${s.id}.json`), path.join(dir, `${hardId}.json`));
  await assert.rejects(f.store.load(hardId), /inseguro/);
  const isolated = path.join(f.base, 'isolated'); await mkdir(isolated);
  await symlink(path.join(f.base, 'elsewhere'), path.join(isolated, '.orus'));
  await assert.rejects(createSessionStore({ root: isolated }).save(await createSessionStore({ root: isolated }).newSession()), /inseguro/);
});

test('load/list rejeitam permissões abertas e diretório de sessões inseguro', async t => {
  const f = await fixture(); t.after(f.cleanup);
  const s = await f.store.newSession(); await f.store.save(s);
  const file = path.join(f.root, '.orus', 'sessions', `${s.id}.json`);
  await chmod(file, 0o644);
  await assert.rejects(f.store.load(s.id), /Permissões inseguras/);
  await assert.rejects(f.store.list(), /Permissões inseguras/);
  await chmod(file, 0o600);
  await chmod(path.dirname(file), 0o755);
  await assert.rejects(f.store.load(s.id), /Permissões inseguras/);
});


test('metadados não restauram permissões e diretório pai gravável por terceiros é recusado', async t => {
  const f = await fixture(); t.after(f.cleanup);
  const s = await f.store.newSession();
  s.mode = 'build'; s.auto = true;
  const saved = await f.store.save(s);
  assert.equal(Object.hasOwn(saved, 'mode'), false);
  assert.equal(Object.hasOwn(saved, 'auto'), false);
  const loaded = await f.store.load(s.id);
  assert.equal(Object.hasOwn(loaded, 'mode'), false);
  assert.equal(Object.hasOwn(loaded, 'auto'), false);
  await chmod(path.join(f.root, '.orus'), 0o777);
  await assert.rejects(f.store.list(), /Permissões inseguras/);
  await assert.rejects(f.store.load(s.id), /Permissões inseguras/);
  await assert.rejects(f.store.save(saved), /Permissões inseguras/);
});
