import { createHash } from 'node:crypto';

const WRITES = new Set(['write_file', 'replace_text', 'apply_patch']);
const BYPASS = new Set([...WRITES, 'run_command']);
const fingerprint = args => {
  const keys = Object.keys(args);
  const text = keys.length === 1 && ['patch', 'patch_bytes'].includes(keys[0]) && typeof args[keys[0]] === 'string' ? `patch-text\0${args[keys[0]]}` : JSON.stringify(args, keys.sort());
  return createHash('sha256').update(text).digest('hex');
};

const FORMAT_RE = /Malformed hunk|must start with|Begin Patch|End Patch|envelope|diretiva|directive|Empty hunk|must remove and add|bare @@|campo.*patch|patch_bytes|Argumentos de patch|Argumentos desconhecidos|Envie exatamente um campo|deve ser string com o texto completo|contains NUL|contains control|unpaired surrogate|Invalid relative|Invalid path component|Duplicate target|exceeds 16 targets|Empty add-file|Invalid update hunk/i;
export function classifyPatchRejection(error) {
  const text = typeof error === 'string' ? error : (error?.message ?? String(error ?? ''));
  return FORMAT_RE.test(text) ? 'format' : 'conflict';
}

// Estado efêmero por pedido: não armazena corpos de patches, logs ou segredos.
export function createTaskReliability() {
  const rejected = new Set(), files = new Set(), plans = new Map();
  const testRuns = [], syntaxChecks = [];
  let revision = 0;
  let recovery = false, patchRoute = false, consecutive = 0, total = 0, failures = 0, cancellations = 0;
  let formatRejections = 0, conflictRejections = 0, patchBlockedByFormat = false;
  const hostVerifications = [], hostWarnings = []; let syntaxFailed = false;
  let tests = 'não executados', syntax = 'não verificada', shell = 0, relevant = false;
  function before(name, args) {
    if (name === 'preview_patch' && patchBlockedByFormat) return {
      error: 'preview_patch bloqueado neste pedido após 2 recusas de formato: use replace_text para mudança pontual ou reescreva o trecho com write_file (com aprovação). Não insista no formato de patch.',
      recovery_required: true, executed: false, patch_format_blocked: true,
    };
    if ((recovery && (BYPASS.has(name) || ['run_tests', 'check_syntax'].includes(name))) || (patchRoute && ['write_file', 'replace_text', 'run_command'].includes(name))) return {
      error: 'Houve recusa de patch neste pedido: releia os alvos, obtenha preview_patch válido e edite somente por apply_patch com aprovação manual. Escrita direta e shell permanecem bloqueados até o fim deste pedido; testes/sintaxe só após prévia válida. Não contorne a revisão.',
      recovery_required: true, executed: false,
    };
    if (name === 'preview_patch' && rejected.has(fingerprint(args))) return {
      error: 'Patch já recusado neste pedido; repetição idêntica bloqueada sem executar a ferramenta. Releia o arquivo e corrija o patch completo.',
      recovery_required: true, executed: false,
    };
    return null;
  }
  function record(name, args, result) {
    const failed = Boolean(result?.error), cancelled = result?.cancelled === true || result?.inputRequired === true;
    if (failed) failures++;
    if (cancelled) cancellations++;
    if (name === 'preview_patch') {
      relevant = true;
      if (failed || cancelled || typeof result?.preview_id !== 'string' || typeof result?.plan_id !== 'string' || !Array.isArray(result?.file_statuses)) {
        rejected.add(fingerprint(args)); consecutive++; total++;
        if (!cancelled && classifyPatchRejection(result?.error ?? '') === 'format') {
          // Erro de formato: libera edição pontual; 2ª ocorrência bloqueia o patch.
          formatRejections++; recovery = false; patchRoute = false;
          if (formatRejections >= 2) patchBlockedByFormat = true;
        } else { conflictRejections++; recovery = true; patchRoute = true; }
      } else { recovery = false; consecutive = 0; }
    }
    if (result?.plan_id && Array.isArray(result.file_statuses)) {
      plans.set(result.plan_id, result.file_statuses.filter(f => f.status !== 'applied').map(f => f.path));
    }
    if (WRITES.has(name)) {
      relevant = true;
      if (typeof result?.written === 'string') { revision++; files.add(result.written); tests = 'desatualizados após alteração; executar novamente'; syntax = 'desatualizada após alteração'; }
    }
    if (name === 'run_command') {
      relevant = true;
      if (!failed && !cancelled) { revision++; shell++; tests = 'não certificados por shell; use run_tests'; syntax = 'não certificada por shell'; }
    }
    if (name === 'run_tests' || name === 'check_syntax') {
      relevant = true;
      const value = failed || cancelled ? 'não executados ou recusados' : result?.timedOut ? 'timeout' : result?.ok === true && result?.code === 0 ? (result.truncated ? 'saída truncada; processo retornou zero' : 'aprovados (somente os alvos solicitados)') : 'falharam ou resultado não confirmado';
      if (name === 'run_tests') tests = value; else syntax = value;
      const entries = name === 'run_tests' ? testRuns : syntaxChecks;
      entries.push({ targets: name === 'run_tests' ? (Array.isArray(args.paths) ? args.paths.filter(p => typeof p === 'string') : []) : (typeof args.path === 'string' ? [args.path] : []), code: result?.code ?? null, result: value, revision });
    }
    if (Array.isArray(result?.warnings)) for (const w of result.warnings) hostWarnings.push({ path: w.path ?? null, type: w.type, message: w.message });
    if (result?.verification?.host && result.verification.syntax) {
      const v = result.verification.syntax;
      hostVerifications.push({ path: result.written ?? args?.path ?? null, ok: v.ok === true, code: v.code ?? null, revision });
      syntax = v.ok ? 'verificada pelo host (node --check) no último arquivo JS gravado' : 'ERRO de sintaxe detectado pelo host (node --check)';
      syntaxFailed = !v.ok;
      relevant = true;
    }
    // Erros de auditoria pós-commit ainda carregam evidência de escrita.
    if (result?.applied === true && typeof result?.written === 'string') { relevant = true; files.add(result.written); }
  }
  function evidence() {
    const runs = entries => entries.map(e => ({ ...e, stale: e.revision !== revision }));
    return { written_files: [...files], pending_by_plan: [...plans.values()], tests, syntax, test_runs: runs(testRuns), syntax_checks: runs(syntaxChecks), shell_executions: shell, tool_errors: failures, cancellations, patch_recovery_required: recovery, patch_only_after_rejection: patchRoute, rejected_patch_attempts: total, patch_format_rejections: formatRejections, patch_conflict_rejections: conflictRejections, patch_blocked_by_format: patchBlockedByFormat, host_verifications: hostVerifications, host_warnings: hostWarnings, syntax_failed: syntaxFailed };
  }
  function summary() {
    if (!relevant) return '';
    const e = evidence(), pending = [...new Set(e.pending_by_plan.flat())];
    const details = e.test_runs.map(r => `\nTeste [${r.targets.join(', ') || 'alvos inválidos'}]: ${r.result}; código ${r.code ?? 'indisponível'}${r.stale ? '; desatualizado após alteração/processo' : ''}.`).join('');
    return `REGISTRO LOCAL — evidências das ferramentas, não declaração de conclusão\nArquivos com escrita confirmada: ${e.written_files.join(', ') || 'nenhum'}.\nPendentes nas prévias observadas: ${pending.join(', ') || 'nenhum registrado (não certifica a tarefa)'}.\nTestes: ${tests}. Sintaxe: ${syntax}.` + details + `\nErros de ferramenta: ${failures}; recusas/entrada pendente: ${cancellations}; processos shell: ${shell}.` + (hostWarnings.length ? `\nAlertas do host: ${hostWarnings.length} (imports/dependências/pacotes nativos/segredos; ver resultado das ferramentas).` : '') + (syntaxFailed ? '\nSintaxe falhando no estado atual; não declarar sucesso.' : '') + (recovery ? '\nRecuperação de patch ainda pendente; não declarar sucesso.' : '');
  }
  return { before, record, evidence, summary, exhausted: () => consecutive >= 3 || total >= 5 };
}
