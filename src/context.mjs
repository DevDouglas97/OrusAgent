import { createHash } from 'node:crypto';

// Economia de contexto (0.2.18): tetos por resultado/rodada e compactação
// determinística, sem gastar chamada de modelo para resumir.
export const TOOL_CONTENT_LIMIT = 20000;
export const ROUND_CONTENT_LIMIT = 48000;

export function capToolContent(text, limit = TOOL_CONTENT_LIMIT) {
  if (typeof text !== 'string' || text.length <= limit) return text;
  const budget = Math.max(200, limit - 180);
  const head = Math.floor(budget * 0.7), tail = budget - head;
  return `${text.slice(0, head)}\n[resultado truncado pelo host: ${text.length - limit} caracteres omitidos; use read_lines/search_text para trechos específicos]\n${text.slice(-tail)}`;
}

export function stubToolMessage(message) {
  const content = typeof message.content === 'string' ? message.content : '';
  let parsed = null;
  try { parsed = JSON.parse(content); } catch { /* texto */ }
  return {
    ...message,
    content: JSON.stringify({
      compacted: true,
      ...(parsed?.path ? { path: parsed.path } : {}),
      ...(parsed?.written ? { written: parsed.written } : {}),
      status: parsed?.error ? 'erro' : 'ok',
      ...(parsed?.error ? { error: String(parsed.error).slice(0, 300) } : {}),
      sha256: createHash('sha256').update(content).digest('hex'),
      bytes_omitidos: Buffer.byteLength(content),
      nota: 'Resultado antigo compactado pelo host; releia se precisar do conteúdo atual.',
    }),
  };
}

// Compacta resultados de ferramentas antigos mantendo as últimas `keepLast`
// mensagens tool intactas. Retorna quantas foram compactadas.
export function compactMessages(messages, keepLast = 4) {
  const toolIndexes = messages.map((m, i) => (m?.role === 'tool' ? i : -1)).filter(i => i >= 0);
  const targets = toolIndexes.slice(0, Math.max(0, toolIndexes.length - keepLast));
  let compacted = 0;
  for (const i of targets) {
    const before = messages[i].content?.length ?? 0;
    if (before <= 400) continue;
    messages[i] = stubToolMessage(messages[i]);
    compacted++;
  }
  return compacted;
}

export const messageChars = messages => messages.reduce((n, m) => n + (typeof m?.content === 'string' ? m.content.length : 0) + (m?.tool_calls ? JSON.stringify(m.tool_calls).length : 0), 0);
