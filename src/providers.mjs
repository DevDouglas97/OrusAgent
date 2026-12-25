import fs from 'node:fs/promises';
import { validateEndpoint } from './agent.mjs';

// Failover entre provedores compatíveis com Chat Completions.
// O arquivo providers.json NUNCA contém chaves: só o nome da variável de ambiente.
const MAX_FILE = 32 * 1024;
const MAX_PROVIDERS = 8;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TRAINS = ['yes', 'no', 'unknown'];
const STRATEGIES = ['failover', 'round-robin'];
const SWITCH_STATUS = new Set([429, 500, 502, 503, 504]);
const AUTH_STATUS = new Set([401, 403]);
const ROOT_KEYS = new Set(['strategy', 'maxSwitches', 'cooldownSeconds', 'providers']);
const PROVIDER_KEYS = new Set(['name', 'baseUrl', 'model', 'apiKeyEnv', 'trainsOnData']);

export const TRAINS_LABEL = { yes: 'SIM', no: 'não', unknown: 'desconhecido' };

function fail(message) { throw new Error(`providers.json: ${message}`); }

// Valida a estrutura (sem ler variáveis de ambiente).
export function parseProviders(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_FILE) fail('arquivo vazio ou maior que 32 KiB.');
  let data;
  try { data = JSON.parse(text); } catch { fail('JSON inválido.'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('o conteúdo precisa ser um objeto.');
  for (const key of Object.keys(data)) if (!ROOT_KEYS.has(key)) fail(`campo desconhecido "${key}".`);
  const strategy = data.strategy ?? 'failover';
  if (!STRATEGIES.includes(strategy)) fail('strategy deve ser "failover" ou "round-robin".');
  const maxSwitches = data.maxSwitches ?? 3;
  if (!Number.isInteger(maxSwitches) || maxSwitches < 1 || maxSwitches > 8) fail('maxSwitches deve ser inteiro de 1 a 8.');
  const cooldownSeconds = data.cooldownSeconds ?? 120;
  if (!Number.isInteger(cooldownSeconds) || cooldownSeconds < 5 || cooldownSeconds > 3600) fail('cooldownSeconds deve ser inteiro de 5 a 3600.');
  if (!Array.isArray(data.providers) || !data.providers.length) fail('providers precisa ser uma lista com pelo menos um item.');
  if (data.providers.length > MAX_PROVIDERS) fail(`no máximo ${MAX_PROVIDERS} provedores.`);
  const seen = new Set();
  const providers = data.providers.map((item, index) => {
    const label = `provedor #${index + 1}`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail(`${label} precisa ser um objeto.`);
    for (const key of Object.keys(item)) {
      if (/key|token|secret|password|senha|chave/i.test(key) && key !== 'apiKeyEnv') fail(`${label}: nunca coloque chaves no arquivo; use apiKeyEnv com o NOME da variável.`);
      if (!PROVIDER_KEYS.has(key)) fail(`${label}: campo desconhecido "${key}".`);
    }
    if (typeof item.name !== 'string' || !NAME.test(item.name)) fail(`${label}: name deve ter 1 a 40 caracteres (letras, números, ponto, hífen ou sublinhado).`);
    if (seen.has(item.name)) fail(`name repetido: ${item.name}.`);
    seen.add(item.name);
    if (typeof item.baseUrl !== 'string') fail(`${item.name}: baseUrl obrigatório.`);
    let baseUrl;
    try { baseUrl = validateEndpoint(item.baseUrl); } catch (error) { fail(`${item.name}: ${error.message}`); }
    if (typeof item.model !== 'string' || !item.model.trim() || item.model.length > 200 || /[\s\0]/.test(item.model)) fail(`${item.name}: model obrigatório, sem espaços.`);
    if (typeof item.apiKeyEnv !== 'string' || !ENV_NAME.test(item.apiKeyEnv)) {
      fail(`${item.name}: apiKeyEnv deve ser o NOME de uma variável de ambiente (ex.: NVIDIA_API_KEY), nunca a chave.`);
    }
    const trainsOnData = item.trainsOnData ?? 'unknown';
    if (!TRAINS.includes(trainsOnData)) fail(`${item.name}: trainsOnData deve ser "yes", "no" ou "unknown".`);
    return { name: item.name, baseUrl, model: item.model, apiKeyEnv: item.apiKeyEnv, trainsOnData };
  });
  return { strategy, maxSwitches, cooldownSeconds, providers };
}

export async function loadProvidersFile(file) {
  let handle;
  try { handle = await fs.open(file, 'r'); }
  catch (error) { throw new Error(`Não foi possível abrir ${file}: ${error.code ?? 'erro'}.`); }
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.size > MAX_FILE) fail('precisa ser um arquivo comum de até 32 KiB.');
    return parseProviders(await handle.readFile('utf8'));
  } finally { await handle.close(); }
}

// Resolve as chaves nas variáveis de ambiente. Provedores sem chave ficam de fora (com aviso).
export function resolveProviders(config, env = process.env) {
  const usable = [], skipped = [];
  for (const provider of config.providers) {
    const apiKey = env[provider.apiKeyEnv];
    if (typeof apiKey === 'string' && apiKey.trim()) usable.push({ ...provider, apiKey: apiKey.trim() });
    else skipped.push({ name: provider.name, apiKeyEnv: provider.apiKeyEnv });
  }
  if (!usable.length) fail(`nenhum provedor tem chave configurada (variáveis ausentes: ${skipped.map(s => s.apiKeyEnv).join(', ')}).`);
  return { ...config, providers: usable, skipped };
}

// Classifica o erro: 'switch' (troca), 'auth' (troca com cooldown longo de configuração) ou 'fatal'.
export function classifyFailure(error) {
  if (!error) return { kind: 'fatal' };
  if (SWITCH_STATUS.has(error.httpStatus)) return { kind: 'switch', reason: `HTTP ${error.httpStatus}` };
  if (AUTH_STATUS.has(error.httpStatus)) return { kind: 'auth', reason: `HTTP ${error.httpStatus}` };
  if (error.timeout === true) return { kind: 'switch', reason: 'tempo limite' };
  if (error.network === true) return { kind: 'switch', reason: 'erro de conexão' };
  return { kind: 'fatal' };
}

export function createProviderRouter({ config, complete, now = () => Date.now(), onSwitch = () => {}, onCall = () => {}, onNotice = () => {}, onAttempt = () => {}, initialCooldowns = {}, onCooldownChange = () => {} }) {
  if (typeof complete !== 'function') throw new TypeError('complete deve ser função.');
  const providers = config.providers;
  const cooldownMs = config.cooldownSeconds * 1000;
  const until = new Map(); // nome -> instante em que volta
  const failures = new Map();
  for (const [name, ts] of Object.entries(initialCooldowns ?? {})) if (Number.isFinite(ts) && ts > now()) until.set(name, ts);
  const persistCooldowns = () => { try { onCooldownChange(Object.fromEntries([...until].filter(([, ts]) => ts > now()))); } catch { /* persistência é best-effort */ } };
  let cursor = 0, switches = 0, trainingWarned = false;
  const ready = provider => (until.get(provider.name) ?? 0) <= now();
  const order = () => {
    const list = providers.map((provider, index) => ({ provider, index }));
    // failover: ordem do arquivo; round-robin: começa no cursor.
    const rotated = config.strategy === 'round-robin' ? [...list.slice(cursor % list.length), ...list.slice(0, cursor % list.length)] : list;
    return rotated.map(item => item.provider);
  };
  const waitInfo = () => {
    const next = Math.min(...providers.map(p => until.get(p.name) ?? 0));
    return Math.max(1, Math.ceil((next - now()) / 1000));
  };
  function warnTraining(provider) {
    if (provider.trainsOnData === 'yes' && !trainingWarned) {
      trainingWarned = true;
      onNotice(`AVISO: o provedor "${provider.name}" pode usar seus pedidos e o código enviado para treino (trainsOnData=sim). Não envie código de terceiros ou dados sensíveis enquanto ele estiver ativo.`);
    }
  }
  async function call(input) {
    // hasPartial(): true se o texto da resposta já começou a aparecer; nesse caso nunca trocamos.
    const { hasPartial, ...args } = input;
    const tried = new Set();
    let last = null;
    while (true) {
      const candidate = order().find(p => ready(p) && !tried.has(p.name));
      if (!candidate) {
        if (last) throw Object.assign(new Error(`Todos os provedores disponíveis falharam (último: ${last.provider}: ${last.error.message}). Nenhuma ferramenta desta resposta foi executada.`), { httpStatus: last.error.httpStatus, providerExhausted: true });
        throw Object.assign(new Error(`Todos os provedores estão em pausa; o primeiro volta em cerca de ${waitInfo()} s.`), { providerExhausted: true });
      }
      warnTraining(candidate);
      try {
        onAttempt({ provider: candidate.name });
        const result = await complete({ ...args, baseUrl: candidate.baseUrl, model: candidate.model, apiKey: candidate.apiKey });
        failures.delete(candidate.name);
        if (config.strategy === 'round-robin') cursor = (providers.indexOf(candidate) + 1) % providers.length;
        onCall({ provider: candidate.name, model: candidate.model, usage: result.usage ?? null, switches });
        return { ...result, provider: candidate.name };
      } catch (error) {
        if (typeof hasPartial === 'function' && hasPartial()) throw error;
        const verdict = classifyFailure(error);
        if (verdict.kind !== 'switch' && verdict.kind !== 'auth') throw error;
        const failCount = (failures.get(candidate.name) ?? 0) + 1;
        failures.set(candidate.name, failCount);
        const backoffSeconds = Math.min(3600, config.cooldownSeconds * 2 ** (failCount - 1));
        const cooldownSeconds = verdict.kind === 'auth' ? 1800 : Math.max(backoffSeconds, error.retryAfterSeconds ?? 0);
        until.set(candidate.name, now() + cooldownSeconds * 1000);
        persistCooldowns();
        tried.add(candidate.name);
        last = { provider: candidate.name, error, auth: verdict.kind === 'auth', cooldownSeconds };
        if (verdict.kind === 'auth') onNotice(`Provedor "${candidate.name}" recusou a chave (${verdict.reason}); pausa longa de ${cooldownSeconds} s (erro de autenticação/configuração). Confira a variável ${candidate.apiKeyEnv}.`);
        if (switches >= config.maxSwitches) {
          throw Object.assign(new Error(`Limite de ${config.maxSwitches} trocas de provedor neste pedido atingido (último: ${candidate.name}, ${verdict.reason}). Nenhuma ferramenta desta resposta foi executada.`), { httpStatus: error.httpStatus, providerExhausted: true });
        }
        const following = order().find(p => ready(p) && !tried.has(p.name));
        if (!following) {
          const allAuth = verdict.kind === 'auth' && tried.size >= providers.length;
          throw Object.assign(new Error(allAuth
            ? `Todos os provedores recusaram a chave (${verdict.reason}): erro de autenticação/configuração. Confira as variáveis de ambiente das chaves; girar a lista não resolve. Nenhuma ferramenta desta resposta foi executada.`
            : `Provedor "${candidate.name}" falhou (${verdict.reason}) e não há outro disponível. Nenhuma ferramenta desta resposta foi executada.`), { httpStatus: error.httpStatus, providerExhausted: true, providerAuth: allAuth });
        }
        switches++;
        await onSwitch({ from: candidate.name, to: following.name, reason: verdict.reason, cooldownSeconds: last.cooldownSeconds, switches });
      }
    }
  }
  return {
    call,
    beginTask() { switches = 0; },
    get switches() { return switches; },
    status() { return providers.map(p => ({ name: p.name, model: p.model, trainsOnData: p.trainsOnData, ready: ready(p), resumeInSeconds: ready(p) ? 0 : Math.ceil((until.get(p.name) - now()) / 1000) })); },
    strategy: config.strategy, maxSwitches: config.maxSwitches,
  };
}

export const EXAMPLE_PROVIDERS = {
  strategy: 'failover', maxSwitches: 3, cooldownSeconds: 120,
  providers: [
    { name: 'nvidia', baseUrl: 'https://integrate.api.nvidia.com/v1', model: 'nvidia/nemotron-3-ultra-550b-a55b', apiKeyEnv: 'NVIDIA_API_KEY', trainsOnData: 'unknown' },
    { name: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openrouter/free', apiKeyEnv: 'OPENROUTER_API_KEY', trainsOnData: 'unknown' },
  ],
};
