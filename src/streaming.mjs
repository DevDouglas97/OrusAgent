const MAX_BYTES = 2 * 1024 * 1024;
const MAX_TOOLS = 16;

function fail(message = 'Stream Chat Completions inválido; nenhuma ferramenta desta resposta foi executada.') { throw Object.assign(new Error(message), { code: 'ORUS_STREAM' }); }

export async function readChatStream(response, { onContent = () => {}, signal } = {}) {
  if (!response || !response.body || typeof response.body.getReader !== 'function') fail();
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let total = 0, buffer = '', dataLines = [], eventType = '', doneEvent = false, ended = false;
  let content = '', roleSeen = false, finishReason = null;
  const tools = new Map();
  let usage;
  const cancel = async () => { try { await reader.cancel(); } catch {} };
  const abortError = () => new Error('Stream cancelado (aborted).');
  const validateUsage = value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
    for (const k of ['prompt_tokens', 'completion_tokens', 'total_tokens'])
      if (value[k] !== undefined && (!Number.isInteger(value[k]) || value[k] < 0)) fail();
    return value;
  };
  const processEvent = (raw, type) => {
    if (type === 'error') fail('API informou erro durante o stream; nenhuma ferramenta desta resposta foi executada.');
    if (raw === '') return;
    if (raw === '[DONE]') { doneEvent = true; return; }
    let obj;
    try { obj = JSON.parse(raw); } catch { fail(); }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) fail();
    if (obj.error !== undefined && obj.error !== null) fail('API informou erro durante o stream; nenhuma ferramenta desta resposta foi executada.');
    if (obj.usage !== undefined && obj.usage !== null) usage = validateUsage(obj.usage);
    if (!Array.isArray(obj.choices)) fail();
    if (!obj.choices.length) return;
    if (obj.choices.length !== 1) fail();
    const choice = obj.choices[0];
    if (!choice || choice.index !== 0) fail();
    const alreadyFinished = finishReason !== null;
    if (choice.finish_reason != null) {
      if (!['stop', 'tool_calls'].includes(choice.finish_reason) || finishReason !== null) fail();
      finishReason = choice.finish_reason;
    }
    if (choice.delta !== undefined && choice.delta !== null) {
      const delta = choice.delta;
      if (!delta || typeof delta !== 'object' || Array.isArray(delta)) fail();
      // NIM e backends OpenAI-compatíveis podem serializar campos opcionais
      // como null em vez de omiti-los. Null não adiciona conteúdo ou chamadas.
      if (alreadyFinished && Object.values(delta).some(value => value !== null)) fail();
      if (delta.role != null) {
        if (delta.role !== 'assistant') fail();
        roleSeen = true;
      }
      if (delta.content !== undefined && delta.content !== null) {
        if (typeof delta.content !== 'string') fail();
        content += delta.content;
        onContent(delta.content);
      }
      if (delta.tool_calls != null) {
        if (!Array.isArray(delta.tool_calls)) fail();
        for (const part of delta.tool_calls) {
          if (!part || typeof part !== 'object' || Array.isArray(part) || !Number.isInteger(part.index) || part.index < 0 || part.index >= MAX_TOOLS) fail();
          let t = tools.get(part.index);
          if (!t) { t = { index: part.index, id: '', type: 'function', function: { name: '', arguments: '' } }; tools.set(part.index, t); }
          if (part.id != null) { if (typeof part.id !== 'string') fail(); t.id += part.id; }
          if (part.type != null) { if (typeof part.type !== 'string' || part.type !== 'function') fail(); t.type = part.type; }
          if (part.function != null) {
            const f = part.function;
            if (!f || typeof f !== 'object' || Array.isArray(f)) fail();
            if (f.name != null) { if (typeof f.name !== 'string') fail(); t.function.name += f.name; }
            if (f.arguments != null) { if (typeof f.arguments !== 'string') fail(); t.function.arguments += f.arguments; }
          }
        }
        if (tools.size > MAX_TOOLS) fail();
      }
    }
  };
  const line = s => {
    if (s === '') {
      const raw = dataLines.join('\n'), type = eventType, hasData = dataLines.length > 0;
      dataLines = []; eventType = '';
      if (hasData) processEvent(raw, type);
      return;
    }
    if (s.startsWith(':')) return;
    const colon = s.indexOf(':');
    const field = colon < 0 ? s : s.slice(0, colon);
    let value = colon < 0 ? '' : s.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') dataLines.push(value);
    else if (field === 'event') eventType = value;
  };
  let abortListener;
  try {
    if (signal?.aborted) throw abortError();
    const abortPromise = signal && new Promise((_, reject) => {
      abortListener = () => { reject(abortError()); void cancel(); };
      signal.addEventListener('abort', abortListener, { once: true });
    });
    while (!doneEvent) {
      const result = await (abortPromise ? Promise.race([reader.read(), abortPromise]) : reader.read());
      if (result.done) { ended = true; break; }
      const chunk = result.value;
      total += chunk.byteLength;
      if (total > MAX_BYTES) fail();
      buffer += decoder.decode(chunk, { stream: true });
      let i;
      while ((i = buffer.search(/[\r\n]/)) !== -1) {
        const c = buffer[i];
        if (c === '\r' && i === buffer.length - 1) break;
        const consume = c === '\r' && buffer[i + 1] === '\n' ? 2 : 1;
        line(buffer.slice(0, i)); buffer = buffer.slice(i + consume);
        if (doneEvent) break;
      }
      if (!doneEvent && buffer.length > MAX_BYTES) fail();
    }
    if (!doneEvent && ended) {
      buffer += decoder.decode();
      // CR isolado também termina linha no SSE; só linhas realmente terminadas
      // são processadas. Um data:[DONE] sem linha em branco continua incompleto.
      let i;
      while (!doneEvent && (i = buffer.search(/[\r\n]/)) !== -1) {
        const consume = buffer[i] === '\r' && buffer[i + 1] === '\n' ? 2 : 1;
        line(buffer.slice(0, i)); buffer = buffer.slice(i + consume);
      }
    }
    if (!doneEvent || finishReason === null) fail('Stream incompleto; nenhuma ferramenta desta resposta foi executada.');
    if (finishReason === 'stop' && tools.size) fail();
    if (finishReason === 'tool_calls' && !tools.size) fail();
    const toolCalls = [...tools.values()].sort((a,b) => a.index - b.index);
    const ids = new Set();
    for (const t of toolCalls) {
      if (!t.id || !t.function.name || !t.function.arguments) fail();
      if (ids.has(t.id)) fail(); ids.add(t.id);
      try { const args = JSON.parse(t.function.arguments); if (!args || typeof args !== 'object' || Array.isArray(args)) fail(); } catch { fail('Argumentos de ferramenta inválidos no stream.'); }
    }
    if (!roleSeen) fail();
    const message = { role: 'assistant', content: content || null };
    if (toolCalls.length) message.tool_calls = toolCalls.map(({ index, ...t }) => t);
    void cancel();
    return { message, usage };
  } catch (error) {
    void cancel();
    if (signal?.aborted) throw abortError();
    if (error.code === 'ORUS_STREAM') throw error;
    throw new Error('Falha de rede ou dados inválidos durante streaming. Nenhuma ferramenta desta resposta foi executada.');
  } finally {
    if (signal && abortListener) signal.removeEventListener('abort', abortListener);
    try { reader.releaseLock(); } catch {}
  }
}
