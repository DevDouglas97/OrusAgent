// Resumo de uso por pedido: requisições à API, leituras, prévias, escritas e processos.
const GROUPS = {
  leituras: ['read_file', 'read_lines', 'list_files', 'find_files', 'search_text', 'project_info', 'load_skill'],
  prévias: ['preview_edit', 'preview_patch'],
  escritas: ['write_file', 'replace_text', 'apply_patch'],
  verificações: ['check_syntax', 'run_tests'],
  comandos: ['run_command'],
  perguntas: ['question'],
};

export function createRequestSummary({ now = () => Date.now() } = {}) {
  const started = now();
  const tools = new Map();
  const providers = new Map();
  let requests = 0, tokens = 0, promptTokens = 0, completionTokens = 0, switches = 0;
  return {
    api(info = {}) {
      requests++;
      if (Number.isFinite(info.usage?.total_tokens)) tokens += info.usage.total_tokens;
      if (Number.isFinite(info.usage?.prompt_tokens)) promptTokens += info.usage.prompt_tokens;
      if (Number.isFinite(info.usage?.completion_tokens)) completionTokens += info.usage.completion_tokens;
      if (info.provider) providers.set(info.provider, (providers.get(info.provider) ?? 0) + 1);
    },
    tool(name) { tools.set(name, (tools.get(name) ?? 0) + 1); },
    switched() { switches++; },
    data() {
      const grouped = {};
      for (const [label, names] of Object.entries(GROUPS)) {
        const n = names.reduce((sum, name) => sum + (tools.get(name) ?? 0), 0);
        if (n) grouped[label] = n;
      }
      return { requests, tokens, promptTokens, completionTokens, switches, seconds: Math.round((now() - started) / 1000), tools: Object.fromEntries(tools), grouped, providers: Object.fromEntries(providers) };
    },
    text() {
      const d = this.data();
      const parts = [`${d.requests} requisição(ões) à API`];
      for (const [label, n] of Object.entries(d.grouped)) parts.push(`${n} ${label}`);
      if (d.tokens) parts.push(`${d.tokens} tokens${d.promptTokens || d.completionTokens ? ` (prompt ${d.promptTokens} + resposta ${d.completionTokens})` : ''}`);
      if (d.switches) parts.push(`${d.switches} troca(s) de provedor`);
      const used = Object.entries(d.providers).map(([name, n]) => `${name}×${n}`).join(', ');
      return `Resumo do pedido: ${parts.join(', ')}; ${d.seconds} s${used ? `; provedores: ${used}` : ''}.`;
    },
  };
}
