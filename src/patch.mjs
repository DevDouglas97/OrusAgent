const MAX_PATCH = 64 * 1024;
const MAX_OUTPUT = 128 * 1024;
const MAX_TARGETS = 16;

const HUNK_NOT_FOUND = 'Hunk recusado: o contexto exato não foi encontrado. Leia o arquivo atual com read_file ou read_lines e use linhas de contexto copiadas literalmente; não invente números de linha nem ajuste espaços. Reenvie um hunk corrigido. Nenhum arquivo foi alterado e nenhuma prévia foi gerada.';
const HUNK_AMBIGUOUS = 'Hunk recusado (Ambiguous): o contexto exato ocorre mais de uma vez. Leia o arquivo atual com read_file ou read_lines e inclua contexto literal suficiente para identificar uma única ocorrência; não invente números de linha nem ajuste espaços. Reenvie um hunk inequívoco. Nenhum arquivo foi alterado e nenhuma prévia foi gerada.';
const HUNK_ORDER = 'Hunk recusado (out of order or overlap): os hunks estão fora de ordem ou se sobrepõem. Leia o arquivo atual com read_file ou read_lines, reconstrua os hunks com contexto literal exato e em ordem, sem inventar números de linha nem ajustar espaços. Nenhum arquivo foi alterado e nenhuma prévia foi gerada.';

function assertText(value, label, { patch = false } = {}) {
  if (typeof value !== 'string') throw new TypeError(`${label} must be a string`);
  if (value.includes('\0') || value.includes('\r')) throw new Error(`${label} contains NUL or CR`);
  if (/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(value)) throw new Error(`${label} contains control characters`);
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error(`${label} contains an unpaired surrogate`);
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) throw new Error(`${label} contains an unpaired surrogate`);
  }
}

function validPath(path) {
  if (!path || path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.includes('\\')) throw new Error(`Invalid relative POSIX path: ${path}`);
  if (path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error(`Invalid path component: ${path}`);
  return path;
}

export function parsePatch(text) {
  assertText(text, 'patch', { patch: true });
  if (Buffer.byteLength(text, 'utf8') > MAX_PATCH) throw new Error('Patch exceeds 64 KiB');
  const begin = text.startsWith('*** Begin Patch\n');
  // Only the LF after the closing marker is optional. Never trim or repair payload.
  const ending = text.endsWith('\n*** End Patch\n') ? 'lf' : text.endsWith('\n*** End Patch') ? 'none' : 'invalid';
  if (!begin || ending === 'invalid') {
    // Fixed labels/booleans only: safe in tool results and operational audit.
    throw new Error(`Invalid patch envelope [begin=${begin ? 'ok' : 'invalid'}; end=${ending}; literal_backslash_n=${text.includes('\\n')}]. Use *** Begin Patch como primeira linha e *** End Patch como última linha, separados por LF real, não \\n literal. LF após End Patch é opcional. Sem cercas Markdown, espaços externos ou prosa. Reenvie preview_patch com o patch completo corrigido; nenhum arquivo do projeto foi alterado por esta prévia.`);
  }
  const endLength = '*** End Patch'.length + Number(ending === 'lf');
  const lines = text.slice('*** Begin Patch\n'.length, -endLength).split('\n');
  if (lines.at(-1) === '') lines.pop();
  const entries = [], seen = new Set();
  let i = 0;
  while (i < lines.length) {
    const directive = lines[i++];
    const match = /^\*\*\* (Add|Update) File: (.+)$/.exec(directive);
    if (!match) throw new Error(`Unknown or malformed directive: ${directive}`);
    const operation = match[1].toLowerCase();
    const path = validPath(match[2]);
    if (seen.has(path)) throw new Error(`Duplicate target: ${path}`);
    seen.add(path);
    if (entries.length >= MAX_TARGETS) throw new Error('Patch exceeds 16 targets');
    if (operation === 'add') {
      const content = [];
      while (i < lines.length && !lines[i].startsWith('*** ')) {
        const line = lines[i++];
        if (!line.startsWith('+')) throw new Error(`Add-file content lines must start with + (linha ${i + 1} do patch, arquivo ${path}): cada linha do novo arquivo leva o prefixo "+"; linha em branco vira um "+" sozinho. Nenhum arquivo foi alterado.`);
        content.push(line.slice(1));
      }
      if (!content.length) throw new Error('Empty add-file content is not supported');
      entries.push({ path, operation, content: `${content.join('\n')}\n` });
      continue;
    }
    const hunks = [];
    while (i < lines.length && lines[i] === '@@') {
      i++;
      const hunk = [];
      while (i < lines.length && lines[i] !== '@@' && !lines[i].startsWith('*** ')) {
        const line = lines[i++];
        if (!/^[ +\-]/.test(line)) throw new Error(`Malformed hunk line (linha ${i + 1} do patch, dentro de ${path}): "${line.slice(0, 60).replace(/[^\x20-\x7e\u00a0-\uffff]/g, '?')}" não começa com "+", "-" ou espaço. Toda linha de hunk precisa de UM caractere de prefixo: "+" adiciona, "-" remove, espaço (um) mantém o contexto; linha em branco de contexto deve ser um único espaço. Para mudança pequena use replace_text. Nenhum arquivo foi alterado.`);
        hunk.push({ kind: line[0], text: line.slice(1) });
      }
      if (!hunk.length) throw new Error('Empty hunk');
      if (!hunk.some(x => x.kind === '-') || !hunk.some(x => x.kind === '+')) throw new Error('Each hunk must remove and add lines');
      hunks.push(hunk);
    }
    if (!hunks.length) throw new Error('Update requires at least one bare @@ hunk');
    entries.push({ path, operation, hunks });
  }
  if (!entries.length) throw new Error('Patch contains no targets');
  return entries;
}

export function applyFilePatch(entry, before) {
  if (!entry || typeof entry !== 'object') throw new TypeError('entry required');
  validPath(entry.path);
  if (entry.operation === 'add') {
    if (before !== null) throw new Error(`Cannot add existing file: ${entry.path}`);
    assertText(entry.content, 'add content');
    if (!entry.content || !entry.content.endsWith('\n')) throw new Error('Added files must be nonempty and LF-terminated');
    if (Buffer.byteLength(entry.content, 'utf8') > MAX_OUTPUT) throw new Error('Output exceeds 128 KiB');
    return entry.content;
  }
  if (entry.operation !== 'update' || typeof before !== 'string') throw new Error('Update requires existing string content');
  assertText(before, 'existing file');
  if (!Array.isArray(entry.hunks) || !entry.hunks.length) throw new Error('Update requires hunks');
  const trailingLf = before.endsWith('\n');
  let source = before.split('\n');
  if (trailingLf) source.pop();
  let cursor = 0;
  for (const hunk of entry.hunks) {
    if (!Array.isArray(hunk) || !hunk.length) throw new Error('Empty hunk');
    const oldLines = hunk.filter(x => x.kind !== '+').map(x => x.text);
    const replacement = hunk.filter(x => x.kind !== '-').map(x => x.text);
    if (!oldLines.length || !hunk.some(x => x.kind === '-') || !hunk.some(x => x.kind === '+')) throw new Error('Invalid update hunk');
    const matches = [];
    for (let at = 0; at <= source.length - oldLines.length; at++) {
      if (oldLines.every((line, n) => source[at + n] === line)) matches.push(at);
    }
    if (matches.length !== 1) throw new Error(matches.length ? HUNK_AMBIGUOUS : HUNK_NOT_FOUND);
    const at = matches[0];
    if (at < cursor) throw new Error(HUNK_ORDER);
    source.splice(at, oldLines.length, ...replacement);
    cursor = at + replacement.length;
  }
  const after = source.join('\n') + (trailingLf ? '\n' : '');
  if (after === before) throw new Error('Update does not change file content');
  assertText(after, 'updated file');
  if (Buffer.byteLength(after, 'utf8') > MAX_OUTPUT) throw new Error('Output exceeds 128 KiB');
  return after;
}

function diffLines(text, prefix) {
  if (!text) return '';
  const lines = text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  return lines.map(line => `${prefix}${line}\n`).join('') + (text.endsWith('\n') ? '' : '\\ No newline at end of file\n');
}

export function renderPatchPreview(entries) {
  if (!Array.isArray(entries)) throw new TypeError('entries must be an array');
  return entries.map(entry => {
    validPath(entry.path);
    if (entry.operation !== 'add' && entry.operation !== 'update') throw new Error('Invalid operation');
    const before = entry.before === null ? '' : entry.before;
    const after = entry.after;
    assertText(before, 'preview before'); assertText(after, 'preview after');
    const count = text => text ? text.split('\n').length - Number(text.endsWith('\n')) : 0;
    return `--- ${entry.operation === 'add' ? '/dev/null' : entry.path}\n+++ ${entry.path}\n@@ -${before ? 1 : 0},${count(before)} +${after ? 1 : 0},${count(after)} @@\n${diffLines(before, '-')}${diffLines(after, '+')}`;
  }).join('\n');
}
