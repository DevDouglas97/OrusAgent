import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { constants as C } from 'node:fs';
import { createProcessRunner } from './process.mjs';
import { definitions as codingDefinitions, createCodingTools } from './coding-tools.mjs';
import { definitions as devDefinitions, createDevTools } from './dev-tools.mjs';
import { validatePermissionPolicy, permissionFor } from './permissions.mjs';
import { definition as questionDefinition, createQuestionHandler } from './question.mjs';
import { definitions as patchDefinitions, createPatchWorkflow } from './patch-workflow.mjs';
import { warningsFor, formatWarnings, isJavaScriptFile } from './verify.mjs';

export const FILE_LIMIT = 128 * 1024;
const BLOCKED = /^(?:\.git|\.hg|\.svn|\.orus|\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.docker|node_modules|\.env(?:\..*)?|\.envrc|\.npmrc|\.pypirc|\.netrc|\.git-credentials|\.htpasswd|credentials(?:\..*)?|secrets(?:\..*)?|auth\.json|terraform\.tfstate(?:\..*)?|id_(?:rsa|dsa|ed25519|ecdsa)(?:\.pub)?)$/i;
const SECRET_EXT = /\.(?:pem|key|p12|pfx|keystore|kdbx|ovpn|tfvars)$/i;
const baseDefinitions = [
  ['list_files', 'Lista uma pasta do projeto, sem recursão. Arquivos ocultos sensíveis são omitidos.', { path: { type: 'string' } }, []],
  ['read_file', 'Lê arquivo UTF-8 de até 128 KiB. O conteúdo será enviado à API.', { path: { type: 'string' } }, ['path']],
  ['write_file', 'Cria ou substitui arquivo UTF-8 após confirmação local e backup se existente.', { path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']],
  ['replace_text', 'Substitui exatamente uma ocorrência de texto, com confirmação e backup.', { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, ['path', 'old_text', 'new_text']],
  ['run_command', 'Propõe comando shell no projeto. Exige confirmação. Não é sandbox e pode acessar toda a máquina.', { command: { type: 'string' } }, ['command']],
].map(([name, description, properties, required]) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } }));
export const definitions = [...baseDefinitions, ...codingDefinitions, ...devDefinitions, questionDefinition, ...patchDefinitions];
const MUTATING = new Set(['write_file', 'replace_text', 'run_command', 'check_syntax', 'run_tests', 'apply_patch']);
const isWebSyntax = (name, args) => name === 'check_syntax' && /\.(?:css|html|htm)$/i.test(args?.path ?? '');
const fatal = e => ['EmergencyStop', 'SafetyError', 'fatalEmergencyStop'].includes(e?.name);

// Poda de backups: últimos 20 por arquivo (tag) e teto global 500 arquivos/50 MiB.
export async function pruneBackups(dir, { perFile = 20, maxFiles = 500, maxBytes = 50 * 1024 * 1024 } = {}) {
  let names; try { names = await fs.readdir(dir); } catch { return 0; }
  const entries = [];
  for (const name of names) {
    if (!name.endsWith('.bak')) continue;
    const file = path.join(dir, name);
    try { const st = await fs.lstat(file); if (st.isFile() && !st.isSymbolicLink()) entries.push({ name, file, size: st.size, mtime: st.mtimeMs, tag: name.split('-')[0] }); } catch {}
  }
  entries.sort((a, b) => b.mtime - a.mtime);
  const perTag = new Map(); let totalBytes = 0, kept = 0, removed = 0;
  for (const e of entries) {
    const tagCount = (perTag.get(e.tag) ?? 0) + 1; perTag.set(e.tag, tagCount);
    if (tagCount > perFile || kept >= maxFiles || totalBytes + e.size > maxBytes) { await fs.unlink(e.file).catch(() => {}); removed++; }
    else { kept++; totalBytes += e.size; }
  }
  return removed;
}

export async function createTools({ root, readOnly = false, approve = async () => false, approvalMode = 'manual', audit = async () => {}, checkStop = async () => {}, mode = 'build', controlApprove = async () => false, permissionPolicy = null, askQuestion = createQuestionHandler(), questionInputAvailable = true, onPatchPreview = async () => {}, skills = null }) {
  const allDefinitions = skills && skills.count > 0 ? [...definitions, skills.definition] : definitions;
  const policy = permissionPolicy == null ? null : validatePermissionPolicy(permissionPolicy);
  const perm = name => permissionFor(policy, name);
  root = await fs.realpath(root);
  if (!(await fs.stat(root)).isDirectory()) throw new Error('Projeto precisa ser uma pasta.');
  if (!['manual', 'automatic'].includes(approvalMode)) throw new Error('Modo de aprovação inválido.');
  if (!['plan', 'build'].includes(mode)) throw new Error('Modo inválido: use plan ou build.');
  let currentMode = mode;
  const isReadOnly = () => readOnly || currentMode === 'plan';
  const undoStack = [], redoStack = [];
  function track(edit) {
    undoStack.push(edit); redoStack.length = 0;
    let bytes = undoStack.reduce((n, e) => n + Buffer.byteLength(e.before ?? '') + Buffer.byteLength(e.after), 0);
    while (undoStack.length > 100 || bytes > 4 * 1024 * 1024) {
      const e = undoStack.shift(); bytes -= Buffer.byteLength(e.before ?? '') + Buffer.byteLength(e.after);
    }
  }
  const runProcess = createProcessRunner(root, { checkStop });
  async function loadPackageJson() {
    try { const pkg = JSON.parse(await read(await resolveSafe('package.json'))); return pkg && typeof pkg === 'object' && !Array.isArray(pkg) ? pkg : null; }
    catch { return null; }
  }
  async function hostWarnings(input, content) {
    try { return warningsFor(content, { path: input, pkg: isJavaScriptFile(input) ? await loadPackageJson() : null }); }
    catch { return []; }
  }
  // Verificação do host após escrita JS: node --check só analisa, não executa.
  async function verifyWritten(result) {
    if (!result || typeof result.written !== 'string' || !isJavaScriptFile(result.written)) return result;
    try {
      const file = await resolveSafe(result.written);
      const raw = await runProcess(process.execPath, ['--check', file], { timeoutMs: 15000, maxOutput: 4000 });
      const ok = raw?.code === 0 && !raw?.timedOut && !raw?.error;
      result.verification = { host: true, syntax: { ok, code: raw?.code ?? null, status: raw?.timedOut ? 'timeout' : ok ? 'sintaxe_valida' : 'erro_de_sintaxe', output: String(raw?.output ?? '').slice(-2000) } };
    } catch (e) { result.verification = { host: true, syntax: { ok: false, code: null, status: 'verificacao_falhou', output: String(e?.message ?? e).slice(0, 500) } }; }
    return result;
  }
  async function confirm(detail, decision, forceManual = false) {
    await checkStop();
    const allowed = (await ((forceManual || perm(decision.tool) === 'ask') ? controlApprove(detail) : approve(detail))) === true;
    decision.approval = allowed ? ((forceManual || perm(decision.tool) === 'ask') ? 'manual' : approvalMode) : 'denied';
    await checkStop();
    if (isReadOnly() && MUTATING.has(decision.tool) && decision.tool !== 'check_syntax') throw new Error('Modo somente leitura.');
    return allowed;
  }
  const blocked = name => BLOCKED.test(name) || SECRET_EXT.test(name);
  async function resolveSafe(input = '.') {
    if (typeof input !== 'string' || input.includes('\0') || path.isAbsolute(input)) throw new Error('Use caminho relativo ao projeto.');
    const parts = input.split(/[\\/]/).filter(p => p !== '.' && p !== '');
    if (parts.some(p => p === '..' || blocked(p))) throw new Error('Caminho bloqueado ou sensível.');
    let current = root;
    for (const part of parts) { current = path.join(current, part); try { if ((await fs.lstat(current)).isSymbolicLink()) throw new Error('Links simbólicos não são permitidos.'); } catch (e) { if (e.code !== 'ENOENT') throw e; } }
    if (current !== root && !current.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) throw new Error('Fora do projeto.');
    return current;
  }
  async function read(file) {
    const fd = await fs.open(file, C.O_RDONLY | C.O_NOFOLLOW);
    try {
      const stat = await fd.stat();
      if (!stat.isFile() || stat.size > FILE_LIMIT) throw new Error('Arquivo inválido ou maior que 128 KiB.');
      if (stat.nlink > 1) throw new Error('Arquivos com hard links não são permitidos.');
      const data = await fd.readFile();
      if (data.length > FILE_LIMIT || data.includes(0)) throw new Error('Arquivo binário ou grande demais.');
      try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data); } catch { throw new Error('Arquivo não contém UTF-8 válido.'); }
    } finally { await fd.close(); }
  }
  async function write(input, content, decision, expectedContent, options = {}) {
    if (isReadOnly()) throw new Error('Modo somente leitura.');
    if (typeof content !== 'string' || Buffer.byteLength(content) > FILE_LIMIT) throw new Error('Conteúdo inválido ou maior que 128 KiB.');
    const file = await resolveSafe(input); let previous = null;
    try { previous = await read(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (expectedContent !== undefined && previous !== expectedContent) throw new Error('Arquivo mudou durante a edição. Leia-o novamente.');
    if (options.createOnly && previous !== null) throw new Error('ORUS.md já existe; não será substituído.');
    const preview = content.length > 8000 ? content.slice(0, 8000) + '\n[prévia truncada]' : content;
    const warnings = await hostWarnings(input, content);
    if (!options.hostApproved && !await confirm(`ESCREVER ${input} (${Buffer.byteLength(content)} bytes; ${previous === null ? 'novo arquivo' : 'substituição com backup'})\n${preview}${formatWarnings(warnings)}`, decision)) return { cancelled: true, ...(warnings.length ? { warnings } : {}) };
    await checkStop();
    if (isReadOnly()) throw new Error('Modo somente leitura.');
    await resolveSafe(input); let latest = null;
    try { latest = await read(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (latest !== previous) throw new Error('Arquivo mudou durante a confirmação. Operação cancelada; leia-o novamente.');
    let backup = null;
    if (previous !== null) {
      const dir = path.join(root, '.orus', 'backups');
      for (const p of [path.join(root, '.orus'), dir]) { try { if ((await fs.lstat(p)).isSymbolicLink()) throw new Error('Pasta de backup não pode ser symlink.'); } catch (e) { if (e.code !== 'ENOENT') throw e; } }
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const tag = createHash('sha256').update(input).digest('hex').slice(0, 12);
      backup = path.join(dir, `${tag}-${Date.now()}-${randomUUID()}.bak`);
      await fs.writeFile(backup, previous, { mode: 0o600, flag: 'wx' });
      await pruneBackups(dir).catch(() => {});
    }
    if (options.createOnly) {
      const fd = await fs.open(file, C.O_WRONLY | C.O_CREAT | C.O_EXCL | C.O_NOFOLLOW, 0o600);
      try { await fd.writeFile(content); } finally { await fd.close(); }
      track({ path: input, before: null, after: content });
      return { written: input, backup: null, ...(warnings.length ? { warnings } : {}) };
    }
    await fs.mkdir(path.dirname(file), { recursive: true }); const temp = path.join(path.dirname(file), `.orus-${randomUUID()}.tmp`);
    try { const mode = previous === null ? 0o600 : (await fs.stat(file)).mode & 0o777; await fs.writeFile(temp, content, { flag: 'wx', mode }); await fs.rename(temp, file); } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
    if (!options.historyReplay) track({ path: input, before: previous, after: content });
    return { written: input, backup: backup ? path.relative(root, backup) : null, ...(warnings.length ? { warnings } : {}) };
  }
  const context = { root, resolveSafe, read, write, readOnly: isReadOnly, approve, runProcess };
  const coding = createCodingTools(context);
  const devNames = new Set(devDefinitions.map(d => d.function.name)); const codingNames = new Set(codingDefinitions.map(d => d.function.name));
  const patchDenied = () => ['apply_patch', 'write_file', 'replace_text'].some(n => perm(n) === 'deny');
  const patches = createPatchWorkflow({ ...context, checkStop, confirm, denied: patchDenied, track, onPatchPreview, hostWarnings });
  async function executeCore(name, args, decision) {
    if (patchDefinitions.some(d => d.function.name === name)) return patches.execute(name, args, decision);
    if (codingNames.has(name)) return coding.execute(name, args, decision);
    if (devNames.has(name)) return createDevTools({ ...context, checkStop, confirm, decision }).execute(name, args);
    switch (name) {
      case 'load_skill': return skills.load(args.name);
      case 'question': { const answer = await askQuestion(args); await checkStop(); return answer; }
      case 'list_files': { const dir = await resolveSafe(args.path ?? '.'); const out = []; const handle = await fs.opendir(dir); for await (const e of handle) { if (blocked(e.name) || e.isSymbolicLink()) continue; out.push({ name: e.name, type: e.isDirectory() ? 'directory' : 'file' }); if (out.length >= 300) break; } return out; }
      case 'read_file': return { path: args.path, content: await read(await resolveSafe(args.path)) };
      case 'write_file': return write(args.path, args.content, decision);
      case 'replace_text': {
        if (isReadOnly()) throw new Error('Modo somente leitura.');
        if (typeof args.old_text !== 'string' || !args.old_text || typeof args.new_text !== 'string') throw new Error('Textos inválidos.');
        const original = await read(await resolveSafe(args.path)); if (original.split(args.old_text).length !== 2) throw new Error('O texto antigo deve ocorrer exatamente uma vez.');
        return write(args.path, original.replace(args.old_text, () => args.new_text), decision, original);
      }
      case 'run_command': {
        if (isReadOnly()) throw new Error('Modo somente leitura.'); if (typeof args.command !== 'string' || !args.command.trim() || args.command.length > 8000) throw new Error('Comando inválido.');
        if (!await confirm(`EXECUTAR SHELL (não isolado; permissões do seu usuário)\nPasta: ${root}\n${args.command}`, decision, perm(name) === 'ask')) return { cancelled: true };
        await checkStop(); return runProcess('/bin/sh', ['-c', args.command]);
      }
      default: throw new Error('Ferramenta desconhecida.');
    }
  }
  async function execute(name, args = {}) {
    await checkStop();
    const decision = { approval: 'not_required', tool: name };
    let result, failure;
    try {
      if (!allDefinitions.some(d => d.function.name === name)) throw new Error('Ferramenta desconhecida.');
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Argumentos inválidos.');
      if (perm(name) === 'deny') { decision.approval = 'denied'; throw new Error('Ferramenta negada pela política.'); }
      if (isReadOnly() && MUTATING.has(name) && !isWebSyntax(name, args)) throw new Error('Modo somente leitura.');
      if (name === 'question' && !questionInputAvailable) result = await createQuestionHandler({ checkStop })(args);
      if (!result && perm(name) === 'ask' && !MUTATING.has(name)) {
        const encoded = JSON.stringify(args);
        const detail = name === 'question' ? 'PERMITIR PERGUNTA question — esta confirmação não autoriza arquivos/processos. O conteúdo será mostrado separadamente.' : `INSPECIONAR ${name}\nArgumentos: ${encoded.slice(0, 4000)}${encoded.length > 4000 ? '\n[argumentos truncados]' : ''}`;
        if (!await confirm(detail, decision, true)) result = { cancelled: true };
      }
      if (!result) result = await verifyWritten(await executeCore(name, args, decision));
      if (result?.cancelled) decision.approval = 'denied';
    } catch (error) {
      failure = error; result = { error: error?.message ?? String(error) };
      if (decision.approval === 'not_required' && MUTATING.has(name)) decision.approval = 'denied';
    }
    // Perguntas/respostas nunca são duplicadas na auditoria, nem em callbacks externos.
    try {
      await audit(name === 'question'
        ? { tool: name, args: {}, result: { answered: result?.answered === true, cancelled: result?.cancelled === true, inputRequired: result?.inputRequired === true, failed: Boolean(failure) }, approval: decision.approval }
        : { tool: name, args, result, approval: decision.approval });
    } catch (error) {
      if (name === 'apply_patch' && result?.applied) {
        // Interrompe como antes, mas não oculta o commit nem permite retry cego.
        const committed = new Error(`Patch já aplicado em ${result.written}; auditoria falhou. Sem rollback. Não repita a aplicação; inspecione o estado e gere nova prévia. Pendentes não aplicados: ${result.remaining_not_applied.join(', ') || 'nenhum'}.`, { cause: error });
        committed.name = fatal(error) ? error.name : 'PatchCommittedAuditError';
        committed.applied = true;
        committed.written = result.written;
        committed.remaining_not_applied = result.remaining_not_applied;
        throw committed;
      }
      throw error;
    }
    if (failure) throw failure;
    return result;
  }
  async function replay(direction) {
    await checkStop();
    if (perm('write_file') === 'deny' || perm('replace_text') === 'deny') { await audit({ tool: direction, args: {}, result: { error: 'Edição negada pela política.' }, approval: 'denied' }); throw new Error('Edição negada pela política.'); }
    if (isReadOnly()) throw new Error('Modo somente leitura: undo/redo bloqueado.');
    const source = direction === 'undo' ? undoStack : redoStack;
    const dest = direction === 'undo' ? redoStack : undoStack;
    const edit = source.at(-1);
    if (!edit) return { empty: true, note: 'Sem edição gerenciada nesta execução. Shell não é reversível por este controle.' };
    if (edit.patch && patchDenied()) { await audit({ tool: direction, args: {}, result: { error: 'Edição de patch negada pela política.' }, approval: 'denied' }); throw new Error('Edição de patch negada pela política.'); }
    const expected = direction === 'undo' ? edit.after : edit.before;
    const target = direction === 'undo' ? edit.before : edit.after;
    const snapshot = async () => { const file = await resolveSafe(edit.path); try { return await read(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
    if (await snapshot() !== expected) throw new Error('Conflito: arquivo mudou fora do histórico; nenhuma alteração feita.');
    const detail = `${direction.toUpperCase()} ${edit.path} — somente edição de arquivo gerenciada; nunca desfaz shell.\n${target === null ? '[remover arquivo criado pelo Orus]' : target}`;
    const allowed = await controlApprove(detail) === true;
    await checkStop();
    if (!allowed) { await audit({ tool: direction, args: { path: edit.path }, result: { cancelled: true }, approval: 'denied' }); return { cancelled: true }; }
    if (isReadOnly()) throw new Error('Modo somente leitura.');
    if (await snapshot() !== expected) throw new Error('Conflito: arquivo mudou durante a confirmação.');
    if (edit.patch && patchDenied()) throw new Error('Edição de patch negada pela política.');
    let result;
    if (edit.patch) result = await patches.replay(edit, target, expected);
    else if (target === null) {
      await fs.unlink(await resolveSafe(edit.path));
      result = { removed: edit.path };
    } else result = await write(edit.path, target, { approval: 'manual' }, expected, { hostApproved: true, historyReplay: true });
    result = await verifyWritten(result);
    source.pop(); dest.push(edit);
    await audit({ tool: direction, args: { path: edit.path }, result, approval: 'manual' });
    return result;
  }
  return {
    root, isReadOnly, get mode() { return currentMode; },
    setMode(value) { if (!['plan', 'build'].includes(value)) throw new Error('Use plan ou build.'); if (readOnly && value === 'build') throw new Error('--read-only é permanente nesta execução. Reinicie sem a flag para construir.'); currentMode = value; },
    get definitions() { return allDefinitions.filter(d => perm(d.function.name) !== 'deny' && (!isReadOnly() || !MUTATING.has(d.function.name))); }, execute,
    undo: () => replay('undo'), redo: () => replay('redo'),
    historyStatus: () => ({ undo: undoStack.length, redo: redoStack.length }),
    async initializeInstruction(content) {
      await checkStop();
      if (perm('write_file') === 'deny') { await audit({ tool: 'initializeInstruction', args: {}, result: { error: 'Edição negada pela política.' }, approval: 'denied' }); throw new Error('Ferramenta negada pela política.'); }
      // Controle interno: initializeProject já exigiu aprovação manual integral.
      return write('ORUS.md', content, { approval: 'manual', tool: 'write_file' }, null, { createOnly: true, hostApproved: true });
    },
  };
}
