import fs from 'node:fs/promises';
import { constants as C } from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

export class EmergencyStop extends Error {
  constructor(message = 'Arquivo .orus/PARAR encontrado; Orus interrompido sem remover a parada.') { super(message); this.name = 'EmergencyStop'; }
}
export class SafetyError extends Error {
  constructor(message, options) { super(message, options); this.name = 'SafetyError'; }
}

// Valores curtos (ex.: KEYTIMEOUT=1, MAX_THINKING_TOKENS=31999) não são credenciais e,
// trocados em todo o texto, corrompem versões, IDs e saídas. Só valores longos são redigidos.
export const MIN_SECRET_LENGTH = 8;
export function usableSecrets(values = []) {
  return [...new Set(values.filter(v => typeof v === 'string' && v.length >= MIN_SECRET_LENGTH))].sort((a, b) => b.length - a.length);
}

export function createRedactor(secretValues = []) {
  const secrets = usableSecrets(secretValues);
  function redact(value) {
    if (typeof value === 'string') {
      let text = value;
      for (const secret of secrets) text = text.split(secret).join('[REDACTED]');
      return text.replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
        .replace(/((?:api[_-]?key|token|password|passwd|senha|secret)\s*["']?\s*[:=]\s*["']?)([^\s,;"']+)/gi, '$1[REDACTED]');
    }
    if (Array.isArray(value)) return value.map(redact);
    if (value && typeof value === 'object') {
      const out = Object.create(null);
      for (const [key, val] of Object.entries(value)) {
        if (/^(?:env|environment|processEnv)$/i.test(key)) continue;
        out[key] = /^(?:api[_-]?key|token|password|passwd|senha|secret|authorization)$/i.test(key) ? '[REDACTED]' : redact(val);
      }
      return out;
    }
    return value;
  }
  // Sanitizador para conteúdo de projeto (ORUS.md, contexto, /init): mantém identificadores como
  // token/targetToken e argumentos JSON, mas remove segredos conhecidos e credenciais Bearer.
  function sanitizeOperational(value) {
    if (typeof value === 'string') {
      let text = value;
      for (const secret of secrets) text = text.split(secret).join('[REDACTED]');
      return text.replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]');
    }
    if (Array.isArray(value)) return value.map(sanitizeOperational);
    if (value && typeof value === 'object') {
      const out = Object.create(null);
      for (const [key, val] of Object.entries(value)) {
        if (/^(?:env|environment|processEnv)$/i.test(key)) continue;
        out[key] = sanitizeOperational(val);
      }
      return out;
    }
    return value;
  }
  redact.operational = sanitizeOperational;
  return redact;
}

export async function createRuntime({ root, secretValues = [] }) {
  root = await fs.realpath(root);
  if (!(await fs.stat(root)).isDirectory()) throw new SafetyError('Projeto precisa ser uma pasta.');
  const privateRoot = path.join(root, '.orus');
  const redact = createRedactor(secretValues);
  async function validateDirectory(dir, create = false) {
    if (create) {
      try { await fs.mkdir(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    const stat = await fs.lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new SafetyError('Diretório privado não pode ser symlink ou outro tipo de arquivo.');
    if (create) await fs.chmod(dir, 0o700);
  }
  async function ensureDir(name = '') {
    try {
      await validateDirectory(privateRoot, true);
      const dir = name ? path.join(privateRoot, name) : privateRoot;
      if (name) await validateDirectory(dir, true);
      return dir;
    } catch (e) { if (e.name === 'SafetyError') throw e; throw new SafetyError('Falha ao preparar armazenamento privado.', { cause: e }); }
  }
  async function checkStop() {
    try { await validateDirectory(privateRoot); }
    catch (e) { if (e.code === 'ENOENT') return; if (e.name === 'SafetyError') throw e; throw new SafetyError('Não foi possível verificar a pasta de parada.', { cause: e }); }
    try { await fs.lstat(path.join(privateRoot, 'PARAR')); }
    catch (e) { if (e.code === 'ENOENT') return; throw new SafetyError('Não foi possível verificar .orus/PARAR.', { cause: e }); }
    throw new EmergencyStop();
  }
  async function validFile(file, allowMissing = true) {
    try {
      const st = await fs.lstat(file);
      if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) throw new SafetyError('Arquivo privado não pode ser symlink, hard link ou outro tipo de arquivo.');
      return true;
    } catch (e) { if (e.code === 'ENOENT' && allowMissing) return false; throw e; }
  }
  async function readPrivate(file, limit = 64 * 1024) {
    await validFile(file, false);
    const fd = await fs.open(file, C.O_RDONLY | C.O_NOFOLLOW);
    try {
      const st = await fd.stat();
      if (!st.isFile() || st.nlink !== 1 || st.size > limit) throw new SafetyError('Arquivo privado inválido ou maior que o limite.');
      const data = await fd.readFile();
      if (data.length > limit) throw new SafetyError('Arquivo privado maior que o limite.');
      return new TextDecoder('utf-8', { fatal: true }).decode(data);
    } finally { await fd.close(); }
  }
  async function atomic(file, text) {
    const temp = path.join(path.dirname(file), `.tmp-${randomUUID()}`);
    let fd;
    try {
      await validFile(file);
      fd = await fs.open(temp, C.O_WRONLY | C.O_CREAT | C.O_EXCL | C.O_NOFOLLOW, 0o600);
      await fd.writeFile(text, 'utf8'); await fd.sync(); await fd.close(); fd = null;
      await validFile(file);
      await fs.rename(temp, file);
    } catch (e) { if (e.name === 'SafetyError') throw e; throw new SafetyError('Falha crítica ao gravar armazenamento privado.', { cause: e }); }
    finally { await fd?.close().catch(() => {}); await fs.rm(temp, { force: true }).catch(() => {}); }
  }
  async function readState() {
    await checkStop(); await ensureDir();
    const file = path.join(privateRoot, 'estado.json');
    if (!await validFile(file)) return { lastExecution: null, executions: 0, lastResult: null };
    try {
      const state = JSON.parse(await readPrivate(file));
      if (!state || typeof state !== 'object' || Array.isArray(state) || !Number.isSafeInteger(state.executions) || state.executions < 0) throw new Error('formato inválido');
      return redact(state);
    } catch (e) { if (e.name === 'SafetyError') throw e; throw new SafetyError('Estado inválido; revise .orus/estado.json antes de continuar.', { cause: e }); }
  }
  async function writeState(state) {
    await checkStop(); await ensureDir();
    await atomic(path.join(privateRoot, 'estado.json'), JSON.stringify(redact(state), null, 2) + '\n');
  }
  async function log(record) {
    // Registrar a conclusão ainda é permitido se PARAR surgiu durante a ação.
    const dir = await ensureDir('logs');
    if (record?.tool === 'question') {
      record = { tool: 'question', args: {}, result: {
        answered: record.result?.answered === true, cancelled: record.result?.cancelled === true,
        inputRequired: record.result?.inputRequired === true, failed: record.result?.failed === true,
      }, approval: record.approval };
    }
    const clean = redact(record ?? {});
    const args = clean.args && typeof clean.args === 'object' && !Array.isArray(clean.args) ? { ...clean.args } : {};
    if (clean.tool === 'preview_patch') {
      // O contador histórico patch_bytes nunca comprova qual campo veio da API.
      // Não guardar o corpo de nenhum dos dois nomes, nem em entrada inválida.
      const fields = ['patch', 'patch_bytes'].filter(k => Object.hasOwn(args, k));
      const input = fields.length === 1 ? args[fields[0]] : null;
      for (const key of Object.keys(args)) delete args[key];
      args.input_field = fields.length === 1 ? fields[0] : fields.length ? 'both' : 'missing';
      args.input_type = input === null ? 'null' : Array.isArray(input) ? 'array' : typeof input;
      args.patch_bytes = typeof input === 'string' ? Buffer.byteLength(input) : 0;
    }
    for (const [key, value] of Object.entries(args)) {
      if (typeof value !== 'string') continue;
      // Auditoria por metadados: conteúdo vira tamanho+hash, nunca o corpo.
      if (/^(?:content|old_text|new_text|command)$/.test(key)) args[key] = { chars: value.length, sha256: createHash('sha256').update(value).digest('hex') };
      else args[key] = value.slice(0, 8000);
    }
    let result = clean.result ?? null;
    if (result && typeof result === 'object' && !Array.isArray(result)) {
      result = { ...result };
      if (Object.hasOwn(result, 'content')) { result.chars = typeof result.content === 'string' ? result.content.length : 0; delete result.content; }
      // Novas leituras da base 0.1.2 não devem duplicar código-fonte no JSONL.
      if (clean.tool === 'read_lines' && Array.isArray(result.lines)) {
        result.returned_lines = result.lines.length;
        delete result.lines;
      }
      if (['preview_edit', 'preview_patch'].includes(clean.tool) && typeof result.diff === 'string') {
        result.diff_chars = result.diff.length;
        delete result.diff;
      }
      if (clean.tool === 'search_text' && Array.isArray(result.results)) {
        result.match_count = result.results.length;
        result.results = result.results.map(item => ({ path: item.path, line: item.line }));
      }
      if (clean.tool === 'project_info' && result.scripts && typeof result.scripts === 'object') {
        result.scriptNames = Object.keys(result.scripts);
        delete result.scripts;
      }
      for (const [key, value] of Object.entries(result)) if (typeof value === 'string') result[key] = /^(?:output|stdout|stderr)$/.test(key) ? value.slice(-2000) : value.slice(0, 2000);
    } else if (typeof result === 'string') result = result.slice(-2000);
    const row = { timestamp: new Date().toISOString(), tool: String(clean.tool ?? 'unknown').slice(0, 200), args, result, approval: ['automatic', 'manual', 'not_required', 'denied'].includes(clean.approval) ? clean.approval : 'not_required' };
    const file = path.join(dir, 'acoes.jsonl');
    let fd;
    try {
      // Rotação 5 MiB × 3 antes de anexar.
      try { const st0 = await fs.lstat(file); if (st0.isFile() && st0.size > 5 * 1024 * 1024) { for (let i = 2; i >= 1; i--) await fs.rename(`${file}.${i}`, `${file}.${i + 1}`).catch(() => {}); await fs.rename(file, `${file}.1`).catch(() => {}); } } catch {}
      await validFile(file);
      fd = await fs.open(file, C.O_WRONLY | C.O_APPEND | C.O_CREAT | C.O_NOFOLLOW, 0o600);
      const st = await fd.stat();
      if (!st.isFile() || st.nlink !== 1) throw new SafetyError('Arquivo de auditoria inseguro.');
      await fd.chmod(0o600); await fd.writeFile(JSON.stringify(row) + '\n'); if (row.approval !== 'not_required') await fd.sync();
    } catch (e) { if (e.name === 'SafetyError') throw e; throw new SafetyError('Falha crítica de auditoria; execução interrompida.', { cause: e }); }
    finally { await fd?.close().catch(() => {}); }
  }
  async function ensureBackups() { await checkStop(); return ensureDir('backups'); }
  async function writeReport(text, date = new Date()) {
    await checkStop(); const dir = await ensureDir('relatorios');
    const iso = date.toISOString();
    const name = `${iso.slice(0, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}.md`;
    await atomic(path.join(dir, name), String(redact(text)).slice(0, 64 * 1024));
    // Retenção: mantém os 200 relatórios mais recentes.
    try { const names = (await fs.readdir(dir)).filter(n => n.endsWith('.md')).sort(); for (const old of names.slice(0, Math.max(0, names.length - 200))) await fs.unlink(path.join(dir, old)).catch(() => {}); } catch {}
    return `.orus/relatorios/${name}`;
  }
  async function wait(ms) {
    if (!Number.isSafeInteger(ms) || ms < 0) throw new Error('Espera inválida.');
    let left = ms;
    while (left > 0) { await checkStop(); const part = Math.min(1000, left); await new Promise(resolve => setTimeout(resolve, part)); left -= part; }
    await checkStop();
  }
  await checkStop(); await ensureDir('logs');
  return { root, checkStop, ensureBackups, log, readState, writeState, writeReport, redact, sanitizeOperational: redact.operational, wait };
}
