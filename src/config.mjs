export { VERSION } from './identity.mjs';
export function parseArgs(args, env = process.env, cwd = process.cwd()) {
  const config = { project: cwd, explicitProject: false, readOnly: false, auto: false, stream: false, tui: false, ciclo: null, taskFile: null, model: env.ORUS_MODEL || env.OPENAI_MODEL, baseUrl: env.ORUS_BASE_URL || env.OPENAI_BASE_URL || 'https://api.openai.com/v1', maxSteps: 12, action: 'run', prompt: '', mode: 'build', sessions: false, resume: null, newSession: false, permissions: null, projectContext: true, apiAttempts: 1, providers: null, retryServerError: false, skills: true, quotaWarn: null, tokenBudget: 150000, umaVez: false };
  const words = [];
  const options = { '--permissions': 'permissions', '--mode': 'mode', '--resume': 'resume', '--project': 'project', '--model': 'model', '--base-url': 'baseUrl', '--max-steps': 'maxSteps', '--ciclo': 'ciclo', '--tarefa-arquivo': 'taskFile', '--api-attempts': 'apiAttempts', '--limite': 'limite', '--providers': 'providers', '--quota': 'quotaWarn', '--token-budget': 'tokenBudget' };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') return { ...config, action: 'help' };
    if (arg === '--version') return { ...config, action: 'version' };
    if (arg === '--about') return { ...config, action: 'about' };
    if (arg === '--tools') { config.action = 'tools'; continue; }
    if (arg === '--doctor') { config.action = 'doctor'; continue; }
    if (arg === '--mapa') { config.action = 'mapa'; continue; }
    if (arg === '--mapa-salvar') { config.action = 'mapa'; config.mapaSalvar = true; continue; }
    if (arg === '--verificar-homelab') { config.action = 'homelab-check'; continue; }
    if (arg === '--relatorios') { config.action = 'reports'; continue; }
    if (arg === '--retry-500') { config.retryServerError = true; continue; }
    if (arg === '--no-skills') { config.skills = false; continue; }
    if (arg === '--stream') { config.stream = true; continue; }
    if (arg === '--no-stream') { config.stream = false; continue; }
    if (arg === '--tui') { config.tui = true; continue; }
    if (arg === '--tui-demo') { config.tui = true; config.action = 'tui-demo'; continue; }
    if (arg === '--sessions') { config.sessions = true; continue; }
    if (arg === '--new-session') { config.sessions = true; config.newSession = true; continue; }
    if (arg === '--list-sessions') { config.action = 'sessions-list'; continue; }
    if (arg === '--init') { config.action = 'init'; continue; }
    if (arg === '--no-project-context') { config.projectContext = false; continue; }
    if (arg === '--permissions-check') { config.action = 'permissions-check'; continue; }
    if (arg === '--auto') { config.auto = true; continue; }
    if (arg === '--uma-vez') { config.umaVez = true; continue; }
    if (arg === '--read-only') { config.readOnly = true; continue; }
    if (arg === '--') { words.push(...args.slice(i + 1)); break; }
    if (Object.hasOwn(options, arg)) {
      const value = args[++i];
      if (typeof value !== 'string' || !value.trim() || value.startsWith('--')) throw new Error(`Falta valor para ${arg}.`);
      config[options[arg]] = value;
      if (arg === '--project') config.explicitProject = true;
      continue;
    }
    if (arg.startsWith('-')) throw new Error(`Opção desconhecida: ${arg}. Use --help.`);
    words.push(arg);
  }
  config.maxSteps = Number(config.maxSteps);
  config.limite = config.limite === undefined || config.limite === null ? 5 : Number(config.limite);
  if (!Number.isInteger(config.limite) || config.limite < 1 || config.limite > 50) throw new Error('--limite deve ser inteiro de 1 a 50 (padrão: 5).');
  if (config.quotaWarn !== null) {
    config.quotaWarn = Number(config.quotaWarn);
    if (!Number.isInteger(config.quotaWarn) || config.quotaWarn < 1 || config.quotaWarn > 1000) throw new Error('--quota deve ser inteiro de 1 a 1000 (requisições por minuto do seu plano).');
  }
  config.tokenBudget = Number(config.tokenBudget);
  if (!Number.isInteger(config.tokenBudget) || config.tokenBudget < 0 || config.tokenBudget > 10000000) throw new Error('--token-budget deve ser inteiro de 0 (sem orçamento) a 10000000 (padrão: 150000).');
  config.apiAttempts = Number(config.apiAttempts);
  if (!Number.isInteger(config.apiAttempts) || config.apiAttempts < 1 || config.apiAttempts > 3) throw new Error('--api-attempts deve ser inteiro de 1 a 3 (padrão: 1).');
  if (!Number.isInteger(config.maxSteps) || config.maxSteps < 1 || config.maxSteps > 50) throw new Error('--max-steps deve ser inteiro de 1 a 50.');
  if (config.auto && !config.explicitProject) throw new Error('--auto exige --project explícito. Nenhuma ação automática foi iniciada.');
  if (config.ciclo !== null) {
    config.ciclo = Number(config.ciclo);
    if (!Number.isSafeInteger(config.ciclo) || config.ciclo < 300 || !Number.isSafeInteger(config.ciclo * 1000)) throw new Error('--ciclo deve ser inteiro de pelo menos 300 segundos.');
    if (!config.taskFile) throw new Error('--ciclo exige --tarefa-arquivo.');
    if (words.length) throw new Error('Em --ciclo, forneça o pedido somente por --tarefa-arquivo.');
  } else if (config.taskFile) throw new Error('--tarefa-arquivo exige --ciclo de pelo menos 300 segundos.');
  if (config.umaVez && config.ciclo === null) throw new Error('--uma-vez exige --ciclo (executa um único ciclo e sai; pensado para systemd oneshot+timer).');
  if (!['plan', 'build'].includes(config.mode)) throw new Error('--mode deve ser plan ou build.');
  if (config.resume !== null) config.sessions = true;
  if (config.resume && config.newSession) throw new Error('--resume e --new-session são incompatíveis.');
  if (config.ciclo !== null && (config.sessions || config.mode === 'plan' || ['init', 'sessions-list'].includes(config.action))) throw new Error('Sessões, init e plan não são combináveis com --ciclo; o ciclo mantém contexto novo por execução.');
  if (config.action === 'init' && (config.readOnly || config.mode === 'plan')) throw new Error('--init grava instruções: requer modo build, sem --read-only.');
  if (['init', 'sessions-list'].includes(config.action) && words.length) throw new Error('Este comando local não aceita pedido para API.');
  if (config.action === 'permissions-check' && words.length) throw new Error('--permissions-check não aceita pedido para API.');
  config.prompt = words.join(' ');
  if (config.prompt.length > 24000) throw new Error('Pedido excede 24 mil caracteres.');
  return config;
}

// Modos contínuos não devem rodar com privilégio de root: um erro do modelo teria alcance total.
export function assertNotRoot(uid) {
  if (uid === 0) throw new Error('--auto e --ciclo não podem rodar como root. Use o usuário dedicado (orus).');
}
