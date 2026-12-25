import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink, readdir, link } from 'node:fs/promises';
import path from 'node:path';

const MAX_BYTES = 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail = message => { throw new Error(message); };

async function statSafe(p, kind, mode) {
  let s;
  try { s = await lstat(p); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  if (s.isSymbolicLink() || (kind === 'file' ? !s.isFile() || s.nlink !== 1 : !s.isDirectory())) fail(`Caminho inseguro: ${p}`);
  if ((s.mode & 0o777) & ~mode) fail(`Permissões inseguras: ${p}`);
  return s;
}

function validateMessages(messages) {
  if (!Array.isArray(messages)) fail('messages deve ser uma lista.');
  const calls = new Map();
  const keys = { user: ['role', 'content'], assistant: ['role', 'content', 'tool_calls'], tool: ['role', 'content', 'tool_call_id'] };
  for (const m of messages) {
    if (!m || typeof m !== 'object' || Array.isArray(m) || !['user', 'assistant', 'tool'].includes(m.role)) fail('Mensagem de conversa inválida; mensagens system não são permitidas.');
    if (Object.keys(m).some(k => !keys[m.role].includes(k))) fail('Campos extras inválidos na mensagem.');
    if (!(m.content === null || typeof m.content === 'string')) fail('content deve ser string ou null.');
    if (m.role === 'tool') {
      if (typeof m.tool_call_id !== 'string' || !m.tool_call_id || !calls.has(m.tool_call_id)) fail('Resultado tool sem chamada correspondente.');
      calls.delete(m.tool_call_id);
    }
    if (m.role === 'assistant' && m.tool_calls !== undefined) {
      if (!Array.isArray(m.tool_calls)) fail('tool_calls inválido.');
      for (const call of m.tool_calls) {
        if (!call || Object.keys(call).some(k => !['id','type','function'].includes(k)) || typeof call.id !== 'string' || !call.id || call.type !== 'function' || !call.function || Object.keys(call.function).some(k => !['name','arguments'].includes(k)) || typeof call.function.name !== 'string' || typeof call.function.arguments !== 'string' || calls.has(call.id)) fail('Chamada de ferramenta inválida.');
        calls.set(call.id, true);
      }
    }
  }
  if (calls.size) fail('Chamada de ferramenta pendente.');
}

export function createSessionStore({ root, sanitize = value => value } = {}) {
  if (typeof root !== 'string' || !root) fail('root é obrigatório.');
  if (typeof sanitize !== 'function') fail('sanitize deve ser uma função.');
  const rootInput = path.resolve(root);
  async function canonicalRoot() { return realpath(rootInput); }
  async function readOnlyDir() {
    const canonical = await canonicalRoot();
    const metadata = path.join(canonical, '.orus');
    const ms = await statSafe(metadata, 'dir', 0o755);
    if (!ms) return { canonical, sessionDir: null };
    const sessionDir = path.join(metadata, 'sessions');
    const ss = await statSafe(sessionDir, 'dir', 0o700);
    return { canonical, sessionDir: ss ? sessionDir : null };
  }
  async function ensureDir() {
    const canonical = await canonicalRoot();
    const metadata = path.join(canonical, '.orus');
    if (!await statSafe(metadata, 'dir', 0o755)) await mkdir(metadata, { mode: 0o700 });
    await statSafe(metadata, 'dir', 0o755);
    const sessionDir = path.join(metadata, 'sessions');
    if (!await statSafe(sessionDir, 'dir', 0o700)) await mkdir(sessionDir, { mode: 0o700 });
    await statSafe(sessionDir, 'dir', 0o700);
    return { canonical, sessionDir };
  }
  function validId(id) { if (typeof id !== 'string' || !UUID.test(id)) fail('ID de sessão inválido.'); }
  async function readStored(file, expectedId, canonical) {
    const before = await statSafe(file, 'file', 0o600);
    if (!before) return null;
    let handle;
    try {
      handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const s = await handle.stat();
      if (!s.isFile() || s.nlink !== 1) fail(`Caminho inseguro: ${file}`);
      if ((s.mode & 0o777) & ~0o600) fail(`Permissões inseguras: ${file}`);
      if (s.size > MAX_BYTES) fail('Arquivo de sessão excede 1 MiB.');
      const data = await handle.readFile();
      if (data.length > MAX_BYTES) fail('Arquivo de sessão excede 1 MiB.');
      let value; try { value = JSON.parse(data.toString('utf8')); } catch { fail('Arquivo de sessão inválido.'); }
      if (!value || value.id !== expectedId || value.root !== canonical) fail('Sessão pertence a outro projeto ou está corrompida.');
      validateMessages(value.messages);
      return { id: value.id, createdAt: value.createdAt, updatedAt: value.updatedAt, root: canonical, messages: value.messages };
    } finally { await handle?.close(); }
  }
  async function newSession() { const now = new Date().toISOString(); return { id: randomUUID(), createdAt: now, updatedAt: now, messages: [] }; }
  async function save(session) {
    if (!session || typeof session !== 'object' || Array.isArray(session)) fail('Sessão inválida.');
    validId(session.id);
    const { canonical, sessionDir } = await ensureDir();
    if (session.root !== undefined && session.root !== canonical) fail('Sessão pertence a outro projeto.');
    validateMessages(session.messages);
    const clean = sanitize({ ...session, root: canonical });
    if (!clean || typeof clean !== 'object' || clean.id !== session.id || clean.root !== canonical) fail('sanitize não pode alterar id ou root.');
    validateMessages(clean.messages);
    const now = new Date().toISOString();
    const payload = { id: clean.id, createdAt: clean.createdAt || now, updatedAt: now, root: canonical, messages: clean.messages };
    const data = Buffer.from(JSON.stringify(payload));
    if (data.length > MAX_BYTES) fail('Sessão excede o limite de 1 MiB.');
    const file = path.join(sessionDir, `${session.id}.json`);
    const prior = await statSafe(file, 'file', 0o600);
    const temp = path.join(sessionDir, `.${session.id}.${randomUUID()}.tmp`);
    let handle;
    try {
      handle = await open(temp, 'wx', 0o600); await handle.writeFile(data); await handle.sync(); await handle.close(); handle = null;
      if (prior) { await statSafe(file, 'file', 0o600); await rename(temp, file); }
      else { await link(temp, file); await unlink(temp); }
    } catch (e) { if (handle) await handle.close().catch(() => {}); await unlink(temp).catch(() => {}); throw e; }
    return payload;
  }
  async function load(id) {
    validId(id);
    const { canonical, sessionDir } = await readOnlyDir();
    if (!sessionDir) return null;
    return readStored(path.join(sessionDir, `${id}.json`), id, canonical);
  }
  async function list() {
    const { canonical, sessionDir } = await readOnlyDir();
    if (!sessionDir) return [];
    const names = await readdir(sessionDir);
    if (names.length > 10000) fail('Limite de arquivos de sessão excedido.');
    const result = [];
    for (const name of names) {
      const match = /^([0-9a-f-]{36})\.json$/i.exec(name);
      if (!match || !UUID.test(match[1])) continue;
      const file = path.join(sessionDir, name);
      // Unsafe filesystem metadata is an error; malformed JSON/content is simply omitted.
      const info = await statSafe(file, 'file', 0o600);
      if (!info) continue;
      try {
        const value = await readStored(file, match[1], canonical);
        if (typeof value.createdAt !== 'string' || typeof value.updatedAt !== 'string') continue;
        result.push({ id: value.id, createdAt: value.createdAt, updatedAt: value.updatedAt, messageCount: value.messages.length });
      } catch (e) { if (/inseguro|Permissões inseguras/.test(e.message)) throw e; }
    }
    return result;
  }
  return { newSession, list, load, save };
}
