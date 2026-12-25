import { randomUUID } from 'node:crypto';
import { parsePatch, applyFilePatch, renderPatchPreview } from './patch.mjs';
import { snapshotPatchFile, commitPatchFile } from './patch-atomic.mjs';
import { formatWarnings } from './verify.mjs';

const schema = (name, description, properties, required) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } });
export const definitions = [
  { type: 'function', function: {
    name: 'preview_patch',
    description: 'Valida patch estrito Add/Update e mostra diff completo sem escrever. Envie exatamente um campo: patch (canônico) OU patch_bytes (alias textual, nunca número ou base64). LF real entre linhas; LF final após *** End Patch é opcional. Sem Markdown, prosa ou espaços externos. Update exige @@ sozinho, contexto exato e linhas - e +. Exemplo Add completo:\n*** Begin Patch\n*** Add File: novo.txt\n+conteúdo\n*** End Patch\nExemplo Update completo:\n*** Begin Patch\n*** Update File: existente.txt\n@@\n-antigo\n+novo\n*** End Patch\nAté 16 arquivos. Retorna preview_id efêmero. Não há transação multifarquivo.',
    parameters: {
      type: 'object',
      properties: {
        patch: { type: 'string', minLength: 1, description: 'Campo canônico: texto UTF-8 completo Begin/End Patch com LF real entre linhas; LF após End Patch opcional. No JSON, serialize quebras uma vez, não envie barra+n literal. Não combinar com patch_bytes.' },
        patch_bytes: { type: 'string', minLength: 1, description: 'Alias explícito de patch: o mesmo texto completo, NÃO contagem de bytes, array ou base64. Não combinar com patch.' },
      },
      required: [], additionalProperties: false,
      oneOf: [{ required: ['patch'] }, { required: ['patch_bytes'] }],
    },
  } },
  schema('apply_patch', 'Aplica SOMENTE um arquivo pendente, com aprovação manual mesmo --auto. Consome preview_id; sucesso parcial pode fornecer next_preview_id para outro arquivo do mesmo plano. Cada arquivo exige nova aprovação; sem lote ou rollback global.', { preview_id: { type: 'string' }, path: { type: 'string' } }, ['preview_id', 'path']),
];
export function patchTextFromArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Argumentos de patch inválidos.');
  const keys = Reflect.ownKeys(args);
  if (keys.some(k => k !== 'patch' && k !== 'patch_bytes')) throw new Error('Argumentos desconhecidos. Use somente patch OU patch_bytes.');
  if (keys.length !== 1) throw new Error('Envie exatamente um campo: patch OU patch_bytes, nunca ambos.');
  const value = args[keys[0]];
  if (typeof value !== 'string') throw new Error('patch ou patch_bytes deve ser string com o texto completo do patch, não contagem de bytes.');
  return value;
}
export function parsePatchCallArguments(raw) {
  // JSON.parse valida a gramática, mas colapsa nomes duplicados. Preserve a
  // rejeição explícita antes de perder essa informação (inclusive escapes).
  const args = JSON.parse(raw);
  const seen = new Set();
  let depth = 0;
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];
    if (char === '"') {
      const start = i++;
      while (i < raw.length) {
        if (raw[i] === '\\') { i += 2; continue; }
        if (raw[i] === '"') break;
        i++;
      }
      if (depth === 1 && /^\s*:/.test(raw.slice(i + 1))) {
        const key = JSON.parse(raw.slice(start, i + 1));
        if (seen.has(key)) throw new Error('Campo JSON de patch duplicado.');
        seen.add(key);
      }
    } else if (char === '{' || char === '[') depth++;
    else if (char === '}' || char === ']') depth--;
  }
  return args;
}
const PREVIEW_BYTES = 48_000;
const PREVIEW_LINES = 8_000;
function boundedPreview(entries) {
  const diff = renderPatchPreview(entries);
  if (Buffer.byteLength(diff) > PREVIEW_BYTES || diff.split('\n').length > PREVIEW_LINES) throw new Error('Diff completo excede 48.000 bytes ou 8.000 linhas. Divida o patch; nenhuma prévia truncada será aprovada.');
  return diff;
}
export function createPatchWorkflow({ root, resolveSafe, read, checkStop, confirm, readOnly, denied, track, onPatchPreview, hostWarnings = async () => [] }) {
  const previews = new Map();
  const snapshot = relative => snapshotPatchFile({ root, relative, resolveSafe, read });
  function remember(plan) {
    const id = randomUUID();
    previews.set(id, plan);
    while (previews.size > 4) previews.delete(previews.keys().next().value);
    return id;
  }
  const statuses = plan => plan.entries.map(e => ({ path: e.path, status: e.status }));
  const pending = plan => plan.entries.filter(e => e.status === 'pending').map(e => e.path);
  async function revalidate(entry) {
    const current = await snapshot(entry.path);
    // O escritor também verifica identidades/metadados; todos os alvos são revalidados aqui.
    if (current.content !== entry.before || JSON.stringify(current.identity) !== JSON.stringify(entry.snapshot.identity) || JSON.stringify(current.parents) !== JSON.stringify(entry.snapshot.parents)) throw new Error('Conflito: alvo da prévia mudou. Gere nova prévia.');
  }
  async function validatePlan(plan) {
    // Inclui os já aplicados: undo/redo e alterações externas invalidam a continuidade.
    for (const entry of plan.entries) await revalidate(entry);
  }
  return {
    async execute(name, args, decision) {
      if (name === 'preview_patch') {
        const parsed = parsePatch(patchTextFromArgs(args)), entries = [];
        for (const entry of parsed) {
          await checkStop();
          const original = await snapshot(entry.path);
          const after = applyFilePatch(entry, original.content);
          entries.push({ path: entry.path, operation: entry.operation, before: original.content, after, snapshot: original, status: 'pending' });
        }
        const diff = boundedPreview(entries);
        const warnings = [];
        for (const entry of entries) { entry.warnings = await hostWarnings(entry.path, entry.after); warnings.push(...entry.warnings); }
        await checkStop();
        await onPatchPreview(`PRÉVIA COMPLETA — NÃO APLICADA\n${diff}${formatWarnings(warnings)}\nUm arquivo por aprovação manual; continuidade não autoriza outros arquivos. Sem transação multifarquivo ou rollback global.`);
        const plan = { plan_id: randomUUID(), entries };
        const id = remember(plan);
        return { preview_id: id, plan_id: plan.plan_id, changed: false, complete: false, status: 'pending', file_statuses: statuses(plan), files: entries.map(({ path, operation }) => ({ path, operation })), diff, truncated: false, application: 'single-file-manual-only', ...(warnings.length ? { warnings } : {}) };
      }
      if (Object.keys(args).some(k => !['preview_id', 'path'].includes(k)) || typeof args.preview_id !== 'string' || typeof args.path !== 'string') throw new Error('preview_id e path são obrigatórios.');
      if (readOnly()) throw new Error('Modo somente leitura.');
      if (denied()) throw new Error('Edição de patch negada pela política.');
      const plan = previews.get(args.preview_id);
      if (!plan) throw new Error('Prévia ausente, expirada ou consumida. Gere nova prévia.');
      const chosen = plan.entries.find(e => e.path === args.path && e.status === 'pending');
      if (!chosen) throw new Error('Alvo não consta da prévia ou já foi aplicado.');
      // Consome antes de qualquer await: o token não pode aprovar duas chamadas concorrentes.
      previews.delete(args.preview_id);
      await validatePlan(plan);
      const diff = boundedPreview([chosen]);
      const review = plan.entries.map(e => `${e.status === 'applied' ? 'APLICADO' : 'PENDENTE'} ${e.path}`).join('\n');
      if (!await confirm(`APLICAR PATCH — APENAS ${chosen.path}\n${diff}\nPlano por arquivo:\n${review}\nEsta aprovação altera somente este arquivo, não os outros ${pending(plan).length - 1} alvos pendentes. Aprovação manual obrigatória. Sem rollback global.${formatWarnings(chosen.warnings ?? [])}`, decision, true)) return { cancelled: true, changed: false, applied: false, complete: false, status: 'cancelled', plan_id: plan.plan_id, file_statuses: statuses(plan), remaining_not_applied: pending(plan), next_preview_id: null, preview_consumed: true };
      await checkStop();
      if (readOnly() || denied()) throw new Error('Modo ou política bloqueou a edição.');
      await validatePlan(plan);
      const result = await commitPatchFile({ root, snapshot: chosen.snapshot, after: chosen.after, resolveSafe, read, checkStop });
      chosen.status = 'applied';
      const remaining = pending(plan);
      const outcome = { ...result, ...(chosen.warnings?.length ? { warnings: chosen.warnings } : {}), applied: true, changed: true, atomic: 'single-file', complete: remaining.length === 0, status: remaining.length ? 'partially_applied' : 'complete', plan_id: plan.plan_id, file_statuses: statuses(plan), remaining_not_applied: remaining, next_preview_id: null, preview_consumed: true };
      // Depois do commit, falhas de bookkeeping não podem parecer ausência de escrita.
      try { track({ path: chosen.path, before: chosen.before, after: chosen.after, patch: true }); }
      catch (error) { outcome.history_warning = `Arquivo já aplicado; registro de undo/redo falhou: ${error.message}`; }
      if (remaining.length && !outcome.history_warning) {
        try {
          const committed = await snapshot(chosen.path);
          if (committed.content !== chosen.after) throw new Error('Arquivo aplicado mudou após o commit.');
          chosen.before = chosen.after;
          chosen.snapshot = committed;
          await validatePlan(plan);
          outcome.next_preview_id = remember(plan);
        } catch (error) {
          outcome.continuation_warning = `Arquivo ${chosen.path} já aplicado, sem rollback. Continuação indisponível: ${error.message} Gere nova prévia sobre o estado atual; não repita a aplicação já confirmada.`;
        }
      }
      return outcome;
    },
    async replay(edit, target, expected) {
      const current = await snapshot(edit.path);
      if (current.content !== expected) throw new Error('Conflito: arquivo mudou fora do histórico.');
      return commitPatchFile({ root, snapshot: current, after: target, resolveSafe, read, checkStop });
    },
  };
}
