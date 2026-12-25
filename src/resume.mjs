// Retomada econômica (0.2.17): histórico compactado + evidência do host.
// Corpos de resultados de ferramentas antigas viram stub curto; o pareamento
// tool_calls/tool é preservado para a API aceitar o histórico.

function stubFor(message, toolName) {
  const content = typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '');
  let parsed = null;
  try { parsed = JSON.parse(content); } catch { /* texto puro */ }
  const file = parsed && typeof parsed === 'object' ? (parsed.path ?? parsed.written ?? null) : null;
  const failed = Boolean(parsed?.error) || parsed?.cancelled === true;
  return JSON.stringify({
    compacted: true,
    tool: toolName ?? 'ferramenta',
    ...(file ? { path: file } : {}),
    status: failed ? 'erro/cancelado' : 'ok',
    ...(parsed?.error ? { error: String(parsed.error).slice(0, 300) } : {}),
    bytes_omitidos: Buffer.byteLength(content),
    nota: 'Resultado antigo omitido na retomada; releia o arquivo/trecho atual antes de editar.',
  });
}

export function compactHistoryForResume(messages) {
  if (!Array.isArray(messages)) return [];
  const names = new Map();
  for (const m of messages) {
    if (m?.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const call of m.tool_calls) if (call?.id) names.set(call.id, call.function?.name);
    }
  }
  return messages.map(m => {
    if (m?.role !== 'tool') return m;
    const content = typeof m.content === 'string' ? m.content : '';
    if (content.length <= 400) return m;
    return { ...m, content: stubFor(m, names.get(m.tool_call_id)) };
  });
}

export function resumePrompt(evidence) {
  const lines = [
    'Continue a tarefa interrompida acima, de onde parou.',
    'Releia os arquivos/trechos atuais antes de editar; não repita ações já concluídas com sucesso nem reaplique o que já foi gravado.',
    'Não repita o patch que falhou sem antes reler o trecho atual; se o formato do patch falhar de novo, use replace_text ou reescreva o trecho.',
  ];
  if (evidence && typeof evidence === 'object') {
    const written = Array.isArray(evidence.written_files) ? evidence.written_files : [];
    const pending = Array.isArray(evidence.pending_by_plan) ? [...new Set(evidence.pending_by_plan.flat())] : [];
    lines.push(`EVIDÊNCIA DO HOST (não é declaração de conclusão): arquivos já gravados: ${written.join(', ') || 'nenhum'}; pendentes: ${pending.join(', ') || 'nenhum registrado'}; testes: ${evidence.tests ?? 'desconhecido'}; sintaxe: ${evidence.syntax ?? 'desconhecida'}; recusas de patch: ${evidence.rejected_patch_attempts ?? 0} (formato: ${evidence.patch_format_rejections ?? 0}, conflito: ${evidence.patch_conflict_rejections ?? 0}).`);
  }
  lines.push('Termine relatando o que foi feito, o que foi verificado e o que falta. Escrita confirmada não é tarefa concluída.');
  return lines.join('\n');
}
