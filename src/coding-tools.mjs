import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_FILE = 128 * 1024;
const MAX_ENTRIES = 2000;
const MAX_DEPTH = 12;
const SKIP_DIRS = new Set(['.git', '.orus', 'node_modules', 'build', 'dist', 'coverage', 'vendor', '.cache', '.venv', 'venv', '__pycache__', 'target', '.next', '.terraform']);
const SKIP_EXT = /\.(?:png|jpe?g|gif|webp|ico|pdf|zip|gz|tar|mp3|mp4|woff2?|ttf|eot|so|dll|exe|bin|class|jar)$/i;

const schema = (name, description, properties, required = []) => ({
  type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
});
export const definitions = [
  schema('find_files', 'Encontra arquivos por substring literal do caminho/nome; percorre com limites e pode truncar.', { path: { type: 'string' }, pattern: { type: 'string' }, max_results: { type: 'integer', minimum: 1, maximum: 200 } }),
  schema('search_text', 'Busca texto literal UTF-8 em arquivos; limitada e não exaustiva.', { query: { type: 'string' }, path: { type: 'string' }, case_sensitive: { type: 'boolean' }, max_results: { type: 'integer', minimum: 1, maximum: 100 } }, ['query']),
  schema('read_lines', 'Lê intervalo de até 200 linhas de arquivo UTF-8.', { path: { type: 'string' }, start_line: { type: 'integer', minimum: 1 }, end_line: { type: 'integer', minimum: 1 } }, ['path']),
  schema('preview_edit', 'Mostra prévia de substituição única sem alterar o arquivo.', { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, ['path', 'old_text', 'new_text']),
];

export function createCodingTools({ root, resolveSafe, read, write: _write, readOnly: _readOnly, approve: _approve }) {
  void _write; void _readOnly; void _approve;
  if (typeof root !== 'string' || typeof resolveSafe !== 'function' || typeof read !== 'function') throw new TypeError('root, resolveSafe e read são obrigatórios.');
  const integer = (v, name, min, max, fallback) => {
    if (v === undefined) return fallback;
    if (!Number.isInteger(v) || v < min || (max !== undefined && v > max)) throw new TypeError(`${name} deve ser inteiro entre ${min} e ${max ?? '∞'}.`);
    return v;
  };
  const string = (v, name, optional = false, fallback = '') => {
    if (v === undefined && optional) return fallback;
    if (typeof v !== 'string') throw new TypeError(`${name} deve ser texto.`);
    return v;
  };
  async function safeRead(rel) {
    const file = await resolveSafe(rel);
    const st = await fs.lstat(file);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE) throw new Error('Arquivo inválido, symlink ou maior que 128 KiB.');
    const content = await read(file);
    if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_FILE) throw new Error('Arquivo inválido ou maior que 128 KiB.');
    return content;
  }
  function relPath(base, abs) { return path.relative(base, abs).split(path.sep).join('/'); }
  async function walk(startRel, visitor) {
    const start = await resolveSafe(startRel);
    const startStat = await fs.lstat(start);
    if (startStat.isSymbolicLink()) throw new Error('Links simbólicos não são permitidos.');
    if (!startStat.isDirectory()) throw new Error('path deve indicar uma pasta para busca.');
    let visited = 0, stopped = false, depthLimited = false, skipped = 0;
    const stack = [{ abs: start, depth: 0 }];
    while (stack.length && !stopped) {
      const current = stack.pop();
      if (current.depth > MAX_DEPTH) continue;
      let dir;
      try { dir = await fs.opendir(current.abs); }
      catch (e) { if (e.code === 'ENOENT' || e.code === 'EACCES' || e.code === 'ENOTDIR') continue; throw e; }
      for await (const ent of dir) {
        if (visited >= MAX_ENTRIES) { stopped = true; break; }
        visited++;
        if (SKIP_DIRS.has(ent.name.toLowerCase())) { skipped++; continue; }
        const abs = path.join(current.abs, ent.name);
        const rel = relPath(root, abs);
        let st;
        try { st = await fs.lstat(abs); } catch { continue; }
        if (st.isSymbolicLink()) { skipped++; continue; }
        try {
          const projectRel = path.relative(root, abs) || '.';
          if (await resolveSafe(projectRel) !== abs) continue;
        } catch { skipped++; continue; }
        if (st.isDirectory()) {
          if (current.depth < MAX_DEPTH) stack.push({ abs, depth: current.depth + 1 });
          else { depthLimited = true; skipped++; }
          continue;
        }
        if (st.isFile() && await visitor({ abs, rel, size: st.size })) { stopped = true; break; }
      }
    }
    return { scanned: visited, truncated: stopped || stack.length > 0 || depthLimited, skipped };
  }
  async function execute(name, args = {}) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new TypeError('Argumentos devem ser um objeto.');
    switch (name) {
      case 'find_files': {
        const base = string(args.path, 'path', true, '.');
        const pattern = string(args.pattern, 'pattern', true, '');
        const max = integer(args.max_results, 'max_results', 1, 200, 100);
        const results = [];
        const traversal = await walk(base, async ({ rel }) => { if (rel.includes(pattern)) results.push(rel); return results.length >= max; });
        return { results, scanned: traversal.scanned, truncated: traversal.truncated || results.length >= max, skipped: traversal.skipped };
      }
      case 'search_text': {
        const query = string(args.query, 'query');
        if (!query) throw new TypeError('query não pode ser vazio.');
        const base = string(args.path, 'path', true, '.');
        if (args.case_sensitive !== undefined && typeof args.case_sensitive !== 'boolean') throw new TypeError('case_sensitive deve ser booleano.');
        const caseSensitive = args.case_sensitive ?? false;
        const max = integer(args.max_results, 'max_results', 1, 100, 50);
        const needle = caseSensitive ? query : query.toLowerCase();
        let bytes = 0, skipped = 0;
        const results = [];
        const traversal = await walk(base, async file => {
          if (file.size > MAX_FILE || file.size === 0 || SKIP_EXT.test(file.rel)) { skipped++; return false; }
          if (bytes + file.size > 4 * 1024 * 1024) { skipped++; return true; }
          let text;
          bytes += file.size;
          try { text = await safeRead(file.rel); }
          catch { skipped++; return false; }
          const haystack = caseSensitive ? text : text.toLowerCase();
          if (!haystack.includes(needle)) return false;
          const lines = text.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            const line = caseSensitive ? lines[i] : lines[i].toLowerCase();
            if (!line.includes(needle)) continue;
            const excerpt = lines[i].length > 300 ? `${lines[i].slice(0, 297)}...` : lines[i];
            results.push({ path: file.rel, line: i + 1, excerpt });
            if (results.length >= max) return true;
          }
          return false;
        });
        return { results, scanned: traversal.scanned, truncated: traversal.truncated || bytes >= 4 * 1024 * 1024 || results.length >= max, skipped: skipped + traversal.skipped, bytes_examined: bytes };
      }
      case 'read_lines': {
        const filePath = string(args.path, 'path');
        const start = integer(args.start_line, 'start_line', 1, undefined, 1);
        const end = integer(args.end_line, 'end_line', start, undefined, start + 199);
        if (end - start + 1 > 200) throw new RangeError('Máximo de 200 linhas por chamada.');
        // Streaming: arquivo grande não é carregado inteiro; para em end_line.
        const abs = await resolveSafe(filePath);
        const st = await fs.lstat(abs);
        if (st.isSymbolicLink() || !st.isFile()) throw new Error('Arquivo inválido ou symlink.');
        const out = []; let lineNo = 0, pending = '', total = null;
        const stream = (await import('node:fs')).createReadStream(abs, { encoding: 'utf8', highWaterMark: 65536 });
        for await (const chunk of stream) {
          pending += chunk;
          let idx;
          while ((idx = pending.indexOf('\n')) >= 0) {
            let line = pending.slice(0, idx); pending = pending.slice(idx + 1);
            if (line.endsWith('\r')) line = line.slice(0, -1);
            lineNo++;
            if (lineNo >= start && lineNo <= end) out.push({ line: lineNo, text: line.slice(0, 8192) });
            if (lineNo >= end) { stream.destroy(); break; }
          }
          if (lineNo >= end) break;
          if (pending.length > 1024 * 1024) pending = pending.slice(-8192); // linha gigante: não acumular
        }
        if (lineNo < end && pending) { lineNo++; if (lineNo >= start) out.push({ line: lineNo, text: pending.replace(/\r$/, '').slice(0, 8192) }); total = lineNo; }
        return { path: filePath, start_line: start, end_line: out.length ? out.at(-1).line : start - 1, lines: out, truncated: total === null };
      }
      case 'preview_edit': {
        const filePath = string(args.path, 'path');
        const oldText = string(args.old_text, 'old_text');
        const newText = string(args.new_text, 'new_text');
        if (!oldText) throw new TypeError('old_text não pode ser vazio.');
        const original = await safeRead(filePath);
        const first = original.indexOf(oldText);
        if (first < 0 || original.indexOf(oldText, first + oldText.length) >= 0) throw new Error('old_text deve ocorrer exatamente uma vez.');
        const updated = original.slice(0, first) + newText + original.slice(first + oldText.length);
        if (Buffer.byteLength(updated, 'utf8') > MAX_FILE) throw new Error('Resultado da edição maior que 128 KiB.');
        const before = original.split(/\r?\n/), after = updated.split(/\r?\n/);
        let prefix = 0;
        while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
        let suffix = 0;
        while (suffix < before.length - prefix && suffix < after.length - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
        let diff = [...before.slice(prefix, before.length - suffix).map(x => `-${x}`), ...after.slice(prefix, after.length - suffix).map(x => `+${x}`)].join('\n');
        if (diff.length > 8000) diff = diff.slice(0, 7990) + '\n[truncado]';
        return { path: filePath, old_occurrences: 1, lines_removed: before.length - prefix - suffix, lines_added: after.length - prefix - suffix, diff, changed: false, truncated: diff.endsWith('[truncado]') };
      }
      default: throw new Error('Ferramenta desconhecida.');
    }
  }
  return { execute };
}
