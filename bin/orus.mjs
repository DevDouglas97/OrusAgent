#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { Writable } from 'node:stream';
import { createTools } from '../src/tools.mjs';
import { completion, runTask, validateEndpoint } from '../src/agent.mjs';
import { VERSION, parseArgs, assertNotRoot } from '../src/config.mjs';
import { createRuntime, createRedactor, SafetyError, EmergencyStop } from '../src/runtime.mjs';
import { runDaemon } from '../src/daemon.mjs';
import { createProcessRunner } from '../src/process.mjs';
import { createRateLimiter } from '../src/rate-limit.mjs';
import { collectObservation } from '../src/observer.mjs';
import { buildCycleContext } from '../src/cycle-context.mjs';
import { evaluateObservation, summarizeObservation, gatherHomelabFacts, checkHomelab, readLocalHistory, formatLocalHistory } from '../src/homelab.mjs';
import { IDENTITY, SCOPE } from '../src/identity.mjs';
import { canUseTui, createTui } from '../src/tui.mjs';
import { createSessionStore } from '../src/sessions.mjs';
import { initializeProject } from '../src/project-init.mjs';
import { loadPermissionPolicy } from '../src/permissions.mjs';
import { loadProjectContext } from '../src/project-context.mjs';
import { createStreamOutput, sanitizeTerminal } from '../src/stream-output.mjs';
import { createQuestionHandler } from '../src/question.mjs';
import os from 'node:os';
import { loadProvidersFile, resolveProviders, createProviderRouter, TRAINS_LABEL } from '../src/providers.mjs';
import { createQuotaMonitor } from '../src/quota.mjs';
import { createRequestSummary } from '../src/summary.mjs';
import { scanSource, describeScan, createSkillStore } from '../src/skills.mjs';
import { completeHistory } from '../src/agent.mjs';
import { compactHistoryForResume, resumePrompt } from '../src/resume.mjs';
import { buildSpecification } from '../src/spec.mjs';
import { buildProjectMap } from '../src/mapa.mjs';

const HELP = `Orus ${VERSION} — agente especializado em programação, 15 ferramentas e TUI opcional
${SCOPE}

Uso:
  node bin/orus.mjs [opções] ["pedido"]
  node bin/orus.mjs --tui --project /projeto
  node bin/orus.mjs --tui-demo
  node bin/orus.mjs --project /projeto --read-only "Explique o código"
  node bin/orus.mjs --project /projeto --auto --ciclo 900 --tarefa-arquivo /etc/orus/tarefa.txt
  node bin/orus.mjs --project /projeto --read-only --ciclo 900 --tarefa-arquivo deploy/tarefa-observacao.txt

Sem --tui: CLI simples preservada. Sem pedido: conversa interativa.
Sem --auto: toda escrita/processo continua exigindo sim.
Patches: preview_patch mostra diff completo; apply_patch aplica UM arquivo,
sempre com sim manual, inclusive --auto. next_preview_id permite continuar
o plano, com nova confirmação para cada arquivo. Sem transação ou rollback global.

Opções:
  --project PASTA         Raiz das ferramentas de arquivo (padrão: pasta atual)
  --stream                Streaming SSE opt-in; prévia parcial nunca é reenviada
  --no-stream             JSON completo (padrão); alternativa para provedores sem SSE
  --tui                   Interface de terminal preta/dourada com o olho de Orus, opt-in
                          (ORUS_NO_EYE=1 remove o olho; ORUS_NO_ANIMATION=1 o deixa parado)
  --tui-demo              Prévia offline da interface; sem API nem ações; o olho percorre seus estados
  --mode plan|build       Planejar sem processos/escritas ou construir (padrão: build)
  --sessions              Persistir conversa localmente, opt-in; inicia sessão nova
  --new-session           Criar sessão persistente nova explicitamente
  --resume UUID           Retomar sessão deste projeto; ativa persistência
  --list-sessions         Listar metadados locais, sem API ou criar arquivos
  --init                  Análise offline e prévia de ORUS.md; exige sim mesmo --auto
  --permissions ARQUIVO   JSON relativo ao projeto; somente ask/deny; opt-in explícito
  --permissions-check     Exibir política efetiva offline; sem API ou criar estado
  --no-project-context    Não carregar ORUS.md/AGENTS.md automaticamente
  --read-only             Nove ferramentas: inspeção/prévia e perguntas; sem escrita/processos do modelo
  --auto                  Aprovação automática EXPLÍCITA; exige --project
  --ciclo SEGUNDOS        Ciclos sequenciais; mínimo 300 s, sem sobreposição
  --uma-vez               Com --ciclo: executa um único ciclo e sai (systemd oneshot+timer)
  --tarefa-arquivo CAMINHO Lê novamente o pedido a cada ciclo; exige --ciclo
  --model NOME            Modelo compatível com Chat Completions e tools
  --base-url URL          Base da API (padrão: https://api.openai.com/v1)
  --max-steps N           Rodadas por pedido: 1 a 50 (padrão: 12)
  --api-attempts N        Tentativas API opt-in: 1 a 3 (padrão: 1); retry de HTTP 429/502/503/504 não garante ausência de cobrança duplicada
  --retry-500             Inclui HTTP 500 no retry de --api-attempts (opt-in; esperas de 1,6 s e 3,2 s)
  --providers ARQUIVO     Failover entre provedores (JSON com name, baseUrl, model, apiKeyEnv, trainsOnData);
                          troca em 429/500/502/503/504, 401/403 (pausa longa), timeout e erro de conexão. A chave NUNCA vai no arquivo.
  --quota N               Avisa quando as tentativas por minuto deste processo chegam a 80% de N
  --token-budget N        Orçamento de tokens por pedido (padrão: 150000; 0 desativa)
  --no-skills             Não carrega skills nem comandos (~/.orus/skills, ~/.orus/comandos, skills/, comandos/)
  --doctor                Diagnóstico local, sem API e sem criar .orus
  --mapa                  Mapa do projeto offline (sem API/token); --mapa-salvar grava ORUS-MAPA.md
  --verificar-homelab     Checa instalação homelab (root, Node, env sem valor, units, servicos.txt); sem API
  --relatorios            Lista relatórios e alertas recentes do projeto; sem API
  --limite N              Quantidade para --relatorios (1 a 50, padrão 5)
  --tools                 Catálogo JSON offline: 15 ferramentas, ou 9 em --read-only
  --about                 Identidade e escopo, offline
  --version               Versão
  --help                  Ajuda

TUI: exige entrada/saída TTY e terminal ANSI; sem suporte, usa CLI simples.
PageUp/PageDown: histórico. /sair: encerra conversa. Ctrl+C: encerra sessão.
Comandos locais: /mode plan, /mode build, /session list|new|resume UUID,
/undo, /redo, /init, /permissions, /context, /continuar, /skills, /provedores, /help. /new limpa conversa em memória (ou cria sessão opt-in).
Sessões podem conter texto do projeto: ficam locais e voltam à API ao retomar.
question pede esclarecimentos com escolhas ou texto; /cancelar cancela a pergunta.
Respostas não autorizam ações; sem TTY e em --ciclo question retorna inputRequired.
Não informe credenciais: respostas seguem para a API e sessões opt-in.
Undo/redo só de edições dedicadas nesta execução; nunca efeitos de shell.
NO_COLOR ou TERM=dumb desativam TUI. Não há aprovação por atalho/Enter vazio.
Ambiente: ORUS_API_KEY, ORUS_MODEL, ORUS_BASE_URL; aliases OPENAI_*.
.env não é carregado. Não coloque credenciais na URL, tarefa ou projeto.
PARAR: crie <projeto>/.orus/PARAR; o arquivo não será apagado pelo Orus.
Log: .orus/logs/acoes.jsonl. Estado: .orus/estado.json.
Modo automático NÃO é isolado: shell tem as permissões do usuário.
No ciclo --read-only, só o host consulta serviços válidos de servicos.txt
com comandos fixos e grava estado/log/relatório; o modelo não ganha shell.
`;
const clean = value => sanitizeTerminal(String(value));
let rl, runtime, ui, activeRequest;
function emit(kind, text) {
  const redacted = runtime ? runtime.redact(text) : text;
  if (ui && !ui.closed) ui.write(kind, redacted);
  else if (kind === 'error') console.error(clean(redacted));
  else console.log(clean(redacted));
}
let muteInput = false, interrupted = false;
function openInput() {
  const output = new Writable({ write(chunk, encoding, callback) { if (!muteInput) stdout.write(chunk, encoding); callback(); } });
  Object.defineProperties(output, { isTTY: { get: () => stdout.isTTY }, columns: { get: () => stdout.columns } });
  const input = createInterface({ input: stdin, output, terminal: Boolean(stdin.isTTY && stdout.isTTY) });
  input.on('SIGINT', () => { interrupted = true; process.exitCode = 130; activeRequest?.abort(new EmergencyStop('Interrompido por Ctrl+C.')); input.close(); });
  return input;
}
async function question(prompt, { signal, sensitive = false } = {}) {
  if (ui) return ui.question(prompt, { signal, sensitive });
  if (!rl || rl.closed) throw Object.assign(new Error('Entrada do terminal encerrada.'), { code: 'ERR_USE_AFTER_CLOSE' });
  const savedHistorySize = rl.historySize;
  let onClose;
  const closed = new Promise((_, reject) => { onClose = () => reject(interrupted ? new EmergencyStop('Interrompido por Ctrl+C; nenhuma nova rodada executada.') : Object.assign(new Error('Entrada do terminal encerrada.'), { code: 'ERR_USE_AFTER_CLOSE' })); rl.once('close', onClose); });
  try {
    if (sensitive) { rl.history = []; rl.historySize = 0; }
    const pending = rl.question(prompt, { signal });
    if (sensitive) muteInput = true;
    return await Promise.race([pending, closed]);
  } finally {
    muteInput = false; rl.off('close', onClose);
    if (sensitive) { rl.history = []; rl.historySize = savedHistorySize; stdout.write('\n'); }
  }
}
const hasInput = () => Boolean((ui && !ui.closed) || (rl && !rl.closed));

async function main() {
  const config = parseArgs(process.argv.slice(2));
  if (config.action === 'help') { console.log(HELP); return; }
  if (config.action === 'version') { console.log(VERSION); return; }
  if (config.action === 'about') { console.log(`${IDENTITY} ${VERSION}\n${SCOPE}\nEspecialização não é garantia de correção. Código e testes exigem revisão humana.`); return; }
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Requer Node.js 22 ou mais recente.');
  if (config.action === 'tui-demo') {
    if (!canUseTui({ input: stdin, output: stdout })) {
      console.log('Prévia da TUI preta e dourada exige terminal interativo ANSI (TTY), sem NO_COLOR ou TERM=dumb. Nenhuma API ou ação executada.');
      return;
    }
    ui = createTui({ input: stdin, output: stdout, version: VERSION, project: '/projeto/exemplo', model: 'PREVIA OFFLINE / sem API', mode: 'DEMO / sem execução', toolCount: 15 });
    ui.start();
    ui.write('system', 'Interface preta e dourada. Esta prévia não usa API, não cria .orus e não executa ferramentas.');
    ui.write('user', 'Revise o código e proponha uma melhoria pequena.');
    ui.write('assistant', 'Plano de exemplo: inspecionar o projeto, revisar uma prévia, pedir confirmação e executar somente os testes autorizados.');
    ui.write('tool', 'Exemplo visual: search_text > preview_edit > aprovação > check_syntax > run_tests. Nenhuma ferramenta foi executada.');
    ui.write('system', 'Na sessão real, as 13 ferramentas anteriores são preservadas, mais preview_patch e apply_patch. Sem --auto, toda escrita/processo exige digitar sim. PageUp/PageDown navegam pelo histórico.');
    ui.write('system', 'O olho de Orus (canto superior direito) muda a cada 3 s para mostrar os estados: ocioso, pensando, ferramenta, aprovação e erro. Em terminais pequenos ele vira (o) na linha de status.');
    const demoStates = [['Prévia offline / nenhuma ação', 'idle'], ['Aguardando API remota (exemplo)', 'thinking'], ['Ferramenta: read_file (exemplo)', 'tool'], ['Aguardando aprovação explícita / digite sim (exemplo)', 'ask'], ['Tarefa interrompida / erro (exemplo)', 'error']];
    let demoStep = 0;
    ui.setStatus(...demoStates[0]);
    const demoTimer = setInterval(() => { demoStep = (demoStep + 1) % demoStates.length; ui?.setStatus(...demoStates[demoStep]); }, 3000);
    demoTimer.unref?.();
    try { await ui.question('Enter para fechar a prévia > '); }
    catch (error) { if (error.code !== 'ERR_USE_AFTER_CLOSE') throw error; }
    finally { clearInterval(demoTimer); }
    return;
  }
  config.baseUrl = validateEndpoint(config.baseUrl);
  const root = await fs.realpath(path.resolve(config.project));
  if (!(await fs.stat(root)).isDirectory()) throw new Error('Projeto precisa ser uma pasta.');
  const apiKey = process.env.ORUS_API_KEY || process.env.OPENAI_API_KEY;
  const providerConfig = config.providers && ['run', 'doctor'].includes(config.action) ? resolveProviders(await loadProvidersFile(path.resolve(config.providers)), process.env) : null;
  const hasApi = Boolean(providerConfig || (apiKey && config.model));
  // A política só é carregada por flag explícita, nunca de sessão ou instrução.
  const permissionPolicy = config.permissions ? await loadPermissionPolicy({ tools: await createTools({ root, readOnly: true }), file: config.permissions }) : null;
  if (config.action === 'permissions-check') {
    const checked = await createTools({ root, readOnly: config.readOnly, mode: config.mode, permissionPolicy });
    console.log(JSON.stringify({ policy: permissionPolicy, approval: config.auto ? 'automatic-explicit' : 'manual', mode: config.mode, readOnly: config.readOnly, availableTools: checked.definitions.map(d => d.function.name), note: 'ask exige confirmação manual mesmo --auto; deny prevalece. Não é sandbox.' }, null, 2));
    return;
  }
  if (config.action === 'tools') {
    const tools = await createTools({ root, readOnly: config.readOnly, mode: config.mode, permissionPolicy });
    console.log(JSON.stringify({ version: VERSION, identity: IDENTITY, readOnly: tools.isReadOnly(), mode: tools.mode, tools: tools.definitions }, null, 2));
    return;
  }
  if (config.action === 'doctor') {
    console.log(`Identidade: ${IDENTITY}`);
    console.log(`Orus ${VERSION}\nNode: ${process.version}\nArquitetura: ${process.arch}\nUsuário (uid): ${process.getuid?.() ?? 'indisponível'}${process.getuid?.() === 0 ? ' — AVISO: root; --auto e --ciclo serão recusados' : ''}\nExecutável Node: ${process.execPath}\nProjeto: ${clean(root)}\nAPI: ${clean(config.baseUrl)}\nModelo: ${clean(config.model || '(ausente)')}\nChave: ${apiKey ? 'configurada (não exibida)' : 'ausente'}\nAprovação: ${config.readOnly ? 'somente leitura' : config.auto ? 'automática explícita' : 'manual'}\nCiclo: ${config.ciclo ?? '(desativado)'}\nNenhuma chamada de rede realizada. CPU/ISA e conectividade não foram testadas.`);
    if (providerConfig) {
      console.log(`Provedores (${providerConfig.strategy}, até ${providerConfig.maxSwitches} trocas por pedido, pausa de ${providerConfig.cooldownSeconds} s):`);
      for (const p of providerConfig.providers) console.log(`  - ${clean(p.name)}: ${clean(p.baseUrl)} | ${clean(p.model)} | chave em ${clean(p.apiKeyEnv)} (não exibida) | treino com seus dados: ${TRAINS_LABEL[p.trainsOnData]}`);
      for (const p of providerConfig.skipped) console.log(`  - ${clean(p.name)}: SEM CHAVE (variável ${clean(p.apiKeyEnv)} ausente); ficará de fora`);
    }
    if (!hasApi) process.exitCode = 1;
    return;
  }
  if (config.action === 'homelab-check') {
    const { checks, failures } = checkHomelab(gatherHomelabFacts({ root }));
    for (const check of checks) console.log(`[${check.level}] ${check.item}: ${check.detail}`);
    console.log(failures ? `\n${failures} falha(s). Corrija antes de ativar as units.` : '\nNenhuma falha. Avisos não impedem o teste manual.');
    process.exitCode = failures ? 1 : 0;
    return;
  }
  if (config.action === 'mapa') {
    // 100% offline: nenhuma chamada de API, nenhuma chave necessária.
    const map = await buildProjectMap(root);
    console.log(map.markdown);
    if (config.mapaSalvar) {
      if (config.readOnly || config.mode === 'plan') throw new Error('--mapa-salvar não grava em plan/somente leitura; o mapa foi só exibido.');
      const target = path.join(root, 'ORUS-MAPA.md');
      try { if ((await fs.lstat(target)).isSymbolicLink()) throw new Error('ORUS-MAPA.md é symlink; não vou gravar.'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      const temp = path.join(root, `.orus-mapa-${process.pid}.tmp`);
      await fs.writeFile(temp, map.markdown, { mode: 0o600, flag: 'wx' });
      await fs.rename(temp, target);
      console.log('Mapa salvo em ORUS-MAPA.md.');
    }
    return;
  }
  if (config.action === 'reports') {
    console.log(formatLocalHistory(readLocalHistory({ root, limit: config.limite })));
    return;
  }
  if (config.action === 'sessions-list') {
    console.log(JSON.stringify(await createSessionStore({ root }).list(), null, 2));
    return;
  }
  if (config.action === 'init') {
    const redactor = createRedactor(Object.entries(process.env).filter(([key]) => /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i.test(key)).map(([, value]) => value));
    // Análise e recusa não criam .orus. Só a gravação aprovada cria ORUS.md.
    const check = async () => {
      try { const st = await fs.lstat(path.join(root, '.orus')); if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('Pasta .orus insegura.'); }
      catch (e) { if (e.code === 'ENOENT') return; throw e; }
      try { await fs.lstat(path.join(root, '.orus', 'PARAR')); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
      throw new EmergencyStop('Arquivo .orus/PARAR encontrado; inicialização bloqueada.');
    };
    if (stdin.isTTY) rl = openInput();
    const manual = async detail => { emit('approval', detail); if (!rl) { emit('warning', 'Negado: confirmação exige terminal interativo.'); return false; } return (await question('Criar ORUS.md? Digite sim: ')).trim().toLowerCase() === 'sim'; };
    const initTools = await createTools({ root, checkStop: check, permissionPolicy, controlApprove: manual });
    const safeTools = { ...initTools, execute: async (...args) => redactor.operational(await initTools.execute(...args)) };
    const result = await initializeProject({ tools: safeTools, approve: manual, checkStop: check, sanitize: redactor.operational });
    if (result.ok) { runtime = await createRuntime({ root }); await runtime.log({ tool: 'project_init', args: { path: 'ORUS.md' }, result: { written: 'ORUS.md' }, approval: 'manual' }); }
    emit('system', result.ok ? 'ORUS.md criado. Nenhum script, API ou instalação executado.' : 'Inicialização negada; nenhum arquivo criado.');
    return;
  }
  // O ambiente não é serializado; apenas valores potencialmente secretos são usados na limpeza.
  const secretValues = Object.entries(process.env).filter(([key]) => /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i.test(key)).map(([, value]) => value);
  if (providerConfig) secretValues.push(...providerConfig.providers.map(p => p.apiKey));
  if (config.auto || config.ciclo !== null) assertNotRoot(process.getuid?.());
  runtime = await createRuntime({ root, secretValues });
  if (config.tui && hasApi && canUseTui({ input: stdin, output: stdout })) {
    ui = createTui({ input: stdin, output: stdout, version: VERSION, project: root, model: providerConfig ? `failover: ${providerConfig.providers.map(p => p.name).join(' > ')}` : config.model,
      mode: config.readOnly ? 'SOMENTE LEITURA' : config.mode === 'plan' ? 'PLAN / sem processos ou edições' : config.auto ? 'AUTO EXPLICITO / sem isolamento' : 'MANUAL / digite sim',
      onInterrupt: code => { interrupted = true; process.exitCode = code; activeRequest?.abort(new EmergencyStop('Terminal interrompido; requisição cancelada.')); },
      toolCount: config.readOnly || config.mode === 'plan' ? 9 : 15, sanitize: runtime.redact });
    ui.start();
  } else if (config.tui && !canUseTui({ input: stdin, output: stdout })) {
    console.error('TUI indisponível neste terminal; usando CLI simples, sem alterar aprovações.');
  }
  if (config.auto) {
    emit('warning', 'AVISO --auto: escritas e comandos sem regra ask/deny serão aprovados automaticamente, sem perguntas. NÃO é sandbox; as permissões são as do usuário. apply_patch continua manual mesmo --auto. Cada ação é auditada.');
    if (config.readOnly || config.mode === 'plan') emit('warning', '--read-only/plan prevalece: as ferramentas do modelo continuam sem escrita e sem comandos.');
    await runtime.ensureBackups();
  }
  if (!hasApi) throw new Error('Configure ORUS_API_KEY e ORUS_MODEL (ou use --providers). Veja --help e README.md.');
  if (!ui && stdin.isTTY) rl = openInput();
  const manualApprove = async detail => {
    await runtime.checkStop();
    emit('approval', `\n${detail}`);
    if (!hasInput()) { emit('warning', 'Negado: confirmação exige terminal interativo.'); return false; }
    ui?.setStatus('Aguardando aprovação explícita / digite sim');
    return (await question('Autoriza esta ação? Digite sim para confirmar: ')).trim().toLowerCase() === 'sim';
  };
  const approve = async detail => config.auto ? (await runtime.checkStop(), true) : manualApprove(detail);
  const askQuestion = createQuestionHandler({ interactive: Boolean(stdin.isTTY && stdout.isTTY && hasInput() && config.ciclo === null), ask: question, emit, checkStop: runtime.checkStop, sanitize: runtime.redact });
  let skillStore = null;
  if (config.skills) {
    const home = process.env.HOME || os.homedir();
    const scans = [await scanSource({ skillsDir: path.join(home, '.orus', 'skills'), commandsDir: path.join(home, '.orus', 'comandos'), source: 'pessoal' })];
    const projectScan = await scanSource({ skillsDir: path.join(root, 'skills'), commandsDir: path.join(root, 'comandos'), source: 'projeto' });
    const projectItems = describeScan(projectScan);
    if (projectItems.length) {
      if (config.auto || config.ciclo !== null || !hasInput()) emit('warning', `Skills/comandos do projeto IGNORADOS (só são carregados com confirmação interativa): ${projectItems.join(', ')}.`);
      else if (await manualApprove(`CARREGAR skills/comandos do PROJETO: ${projectItems.join(', ')}\nSão textos do repositório (não confiáveis): o conteúdo só vai à API se o modelo pedir load_skill ou você usar o comando. Nunca concedem permissões.`)) scans.push(projectScan);
      else emit('system', 'Skills/comandos do projeto não carregados.');
    }
    skillStore = createSkillStore(scans);
    for (const warning of skillStore.warnings) emit('warning', warning);
    if (skillStore.count || skillStore.commandCount) emit('system', `Skills: ${skillStore.count}; comandos: ${skillStore.commandCount}. Use /skills para listar. Só nome e descrição vão no prompt; o conteúdo vem sob demanda (load_skill).`);
  }
  const tools = await createTools({ root, readOnly: config.readOnly, mode: config.mode, permissionPolicy, controlApprove: manualApprove, approve, approvalMode: config.auto ? 'automatic' : 'manual', audit: runtime.log, checkStop: runtime.checkStop, onPatchPreview: detail => emit('tool', detail), askQuestion, questionInputAvailable: Boolean(stdin.isTTY && stdout.isTTY && hasInput() && config.ciclo === null), skills: skillStore });
  ui?.setContext({ toolCount: tools.definitions.length });
  if (permissionPolicy) emit('system', `Política restritiva carregada de ${config.permissions}; ask exige sim mesmo --auto, deny bloqueia. Mudanças no arquivo só valem após reiniciar. Use /permissions.`);
  emit('system', config.projectContext ? 'Contexto local: ORUS.md e AGENTS.md da raiz serão lidos antes de cada pedido e enviados à API, se existirem. Desative com --no-project-context.' : 'Carregamento automático de contexto local desativado; leituras explícitas continuam disponíveis.');
  const limit = createRateLimiter({ wait: runtime.wait, checkStop: runtime.checkStop });
  const quota = config.quotaWarn ? createQuotaMonitor({ limit: config.quotaWarn }) : null;
  let currentSummary = null, lastProvider = null;
  const savedState = providerConfig ? await runtime.readState().catch(() => null) : null;
  const router = providerConfig ? createProviderRouter({ config: providerConfig, complete: completion,
    initialCooldowns: savedState?.providerCooldowns ?? {},
    onCooldownChange: cooldowns => { void runtime.readState().then(st => runtime.writeState({ ...st, providerCooldowns: cooldowns })).catch(() => {}); },
    onAttempt: () => { if (quota) { const q = quota.record(); if (q.warn) emit('warning', q.message); } },
    onNotice: text => emit('warning', text),
    onSwitch: async ({ from, to, reason, cooldownSeconds, switches }) => {
      currentSummary?.switched();
      emit('warning', `Provedor "${from}" falhou (${reason}); em pausa por ${cooldownSeconds} s. Trocando para "${to}" (troca ${switches}). A chamada é refeita com o mesmo histórico; nenhuma ferramenta tinha sido executada.`);
      await runtime.log({ tool: 'provider_switch', args: { from, to }, result: { reason, cooldownSeconds, switches }, approval: 'not_required' });
    },
    onCall: async ({ provider, model, usage, switches }) => {
      await runtime.log({ tool: 'api_call', args: { provider, model }, result: { switches, total_tokens: usage?.total_tokens ?? null }, approval: 'not_required' });
      if (provider !== lastProvider) { if (lastProvider) emit('system', `Provedor ativo: ${provider} (${model}).`); lastProvider = provider; }
    } }) : null;
  const request = async (messages, definitions) => {
    if (config.auto || config.ciclo !== null) await limit();
    await runtime.checkStop();
    ui?.setStatus('Aguardando API remota');
    if (quota && !router) { const q = quota.record(); if (q.warn) emit('warning', q.message); }
    if (interrupted) throw new EmergencyStop('Terminal interrompido.');
    const controller = new AbortController(); activeRequest = controller;
    let started = false;
    const preview = createStreamOutput({ sanitize: runtime.redact, secretValues, onText: text => {
      if (!started) { started = true; if (ui) ui.beginStream(); else stdout.write('\n[ORUS / prévia] '); }
      if (ui) ui.appendStream(text); else stdout.write(text);
    } });
    const handlers = new Map();
    for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
      const handler = () => { interrupted = true; process.exitCode = code; controller.abort(new EmergencyStop('Requisição interrompida pelo operador.')); };
      handlers.set(signal, handler); process.on(signal, handler);
    }
    try {
      const callArgs = { messages, tools: definitions, stream: config.stream, apiAttempts: config.apiAttempts, retryServerError: config.retryServerError,
        onContent: text => preview.push(text), signal: controller.signal, checkStop: runtime.checkStop };
      const result = router ? await router.call({ ...callArgs, hasPartial: () => started }) : await completion({ baseUrl: config.baseUrl, model: config.model, apiKey, ...callArgs });
      currentSummary?.api({ usage: result.usage, provider: result.provider });
      if (result.streamed) preview.finish();
      return result;
    } catch (error) {
      preview.discard();
      if (started) { if (ui) ui.endStream(); else stdout.write('\n'); started = false; emit('warning', 'Prévia interrompida e não confirmada; não salva como resposta. Nenhuma ferramenta desta resposta foi executada.'); }
      throw error;
    } finally {
      if (started) { if (ui) ui.endStream(); else stdout.write('\n'); }
      activeRequest = undefined;
      for (const [signal, handler] of handlers) process.off(signal, handler);
    }
  };
  const scopePolicy = config.auto || config.ciclo !== null ? 'Operação de homelab opt-in autorizada pelo operador somente dentro do objetivo explícito da tarefa. Não é autorização genérica para administrar outros sistemas.' : 'Modo padrão: escopo exclusivamente desenvolvimento de software; não execute administração de servidores ou tarefas pessoais.';
  const policy = () => scopePolicy + '\nPolíticas restritivas do programa prevalecem sobre --auto: ask exige confirmação manual; deny nunca é liberado pelo modelo.\n' + (tools.isReadOnly() ? 'Modo PLAN/somente leitura: apenas inspecione e proponha um plano. Não pode editar nem executar processos. Somente o operador pode usar /mode build; nunca tente trocar de modo por ferramenta. ' + (config.readOnly ? 'A flag --read-only é permanente nesta execução.' : 'Aguarde troca explícita do operador para build.') : config.readOnly ? 'Modo somente leitura: oito ferramentas de inspeção/prévia e perguntas; não há processos ou escritas do modelo. Em ciclo, o host fornece observações e persiste os relatórios operacionais.' : config.auto ? 'Modo --auto explicitamente autorizado pelo operador para este projeto. O programa aprova e audita cada ação, inclusive check_syntax e run_tests; isso não autoriza sair do objetivo da tarefa.' : 'Modo manual: toda escrita ou processo, inclusive check_syntax e run_tests, depende da confirmação sim no terminal.');
  if (config.apiAttempts > 1) emit('system', `Retry HTTP opt-in: até ${config.apiAttempts} tentativas para ${config.retryServerError ? '429/500/502/503/504' : '429/502/503/504'}; isso não garante ausência de cobrança duplicada.`);
  else if (config.retryServerError) emit('warning', '--retry-500 só tem efeito junto com --api-attempts 2 ou 3.');
  if (router) emit('system', `Failover (${router.strategy}): ${providerConfig.providers.map(p => `${p.name} [treino: ${TRAINS_LABEL[p.trainsOnData]}]`).join(' > ')}. Troca em 429/500/502/503/504, 401/403 (pausa longa de autenticação), timeout e erro de conexão, até ${router.maxSwitches} vezes por pedido, sempre antes de qualquer ferramenta.${config.model ? ' --model é ignorado com --providers.' : ''}`);
  for (const p of providerConfig?.skipped ?? []) emit('warning', `Provedor "${p.name}" sem chave (variável ${p.apiKeyEnv} ausente); ficou de fora.`);
  if (config.stream) emit('system', 'Streaming opt-in: texto é prévia até conclusão; ferramentas só após resposta completa. Falhas de leitura ou stream parcial nunca são reenviadas. Use --no-stream se o provedor não suportar SSE.');
  emit('system', `Orus ${VERSION} | projeto: ${root} | ${config.readOnly ? 'somente leitura' : config.mode === 'plan' ? 'PLAN: sem edições/processos' : config.auto ? 'BUILD AUTOMÁTICO' : 'BUILD: confirmação por ação'}\nAPI: ${providerConfig ? 'failover (' + providerConfig.providers.map(p => p.name).join(' > ') + ')' : config.baseUrl + ' | modelo: ' + config.model}\nPedidos, arquivos lidos e saídas de ferramentas podem ser enviados à API. Use /sair no modo interativo.`);
  let history = [], session = null, lastEvidence = null;
  const store = config.sessions ? createSessionStore({ root, sanitize: runtime.redact }) : null;
  if (store) {
    emit('warning', 'SESSÕES OPT-IN: pedidos, respostas e resultados com texto do projeto serão armazenados localmente em .orus/sessions (0600) e reenviados à API em novos pedidos/retomadas. Redação de segredos não é infalível. Sem criptografia, rotação ou lock entre processos.');
    session = config.resume ? await store.load(config.resume) : await store.newSession();
    if (!session) throw new Error('Sessão não encontrada neste projeto. Use --list-sessions.');
    history = runtime.redact(session.messages);
    if (!config.resume) session = await store.save(session);
    emit('system', `Sessão: ${session.id} | ${history.length} mensagens. Modo/aprovações nunca são restaurados de sessão. Undo/redo começa vazio.`);
  } else emit('system', 'Conversa somente em memória; persistência de sessão desativada. Logs/backups operacionais continuam ativos.');
  const task = async (prompt, echo = true) => {
    if (ui && echo) emit('user', prompt);
    ui?.setStatus('Preparando tarefa');
    currentSummary = createRequestSummary();
    const finishSummary = async () => {
      const summary = currentSummary; currentSummary = null;
      if (!summary) return;
      emit('system', summary.text());
      // O log de auditoria só ganha a linha do resumo quando há failover (para saber quais provedores atenderam).
      if (router) try { await runtime.log({ tool: 'request_summary', args: {}, result: summary.data(), approval: 'not_required' }); } catch (e) { if (['EmergencyStop', 'SafetyError'].includes(e.name)) throw e; }
    };
    try {
      const context = await loadProjectContext({ tools, enabled: config.projectContext, sanitize: runtime.sanitizeOperational });
      if (context.files.length) emit('system', `Contexto: ${context.files.map(f => f.name).join(', ')} (${context.bytes} bytes).`);
      const result = await runTask({ prompt, tools, request, projectContext: context.text, maxSteps: config.maxSteps, checkStop: runtime.checkStop, sanitize: runtime.redact, systemContext: policy() + (skillStore?.catalog() ? '\n' + skillStore.catalog() : ''), history: config.ciclo === null ? history : [], tokenBudget: config.tokenBudget,
        onText: text => emit('assistant', `\n${text}`),
        onTool: name => { currentSummary?.tool(name); ui?.setStatus(`Ferramenta: ${name}`); emit('tool', `[ferramenta: ${name}]`); },
      });
      if (config.ciclo === null) {
        history = result.messages;
        if (store) { await runtime.checkStop(); try { session = await store.save({ ...session, messages: history }); } catch (error) { throw new SafetyError('Falha ao salvar sessão; execução interrompida. Edições já feitas não foram desfeitas.', { cause: error }); } }
      }
      lastEvidence = result.evidence ?? lastEvidence;
      if (result.status === 'incomplete') {
        const error = new Error('Pedido incompleto: recuperação de patch pendente ou sintaxe falhando. Consulte o REGISTRO LOCAL; não foi declarado sucesso.');
        error.name = 'TaskIncompleteError';
        error.evidence = result.evidence;
        throw error;
      }
      await finishSummary();
      ui?.setStatus(config.ciclo === null ? 'Pronto / aguardando pedido' : 'Ciclo concluído / aguardando intervalo');
      return result;
    } catch (error) {
      ui?.setStatus('Tarefa interrompida / erro');
      if (!['EmergencyStop', 'SafetyError'].includes(error.name)) {
        await finishSummary();
        // Guarda o progresso (sem a última rodada incompleta) para /continuar.
        if (error.evidence) lastEvidence = error.evidence;
        if (config.ciclo === null && Array.isArray(error.messages) && error.messages.length) {
          history = error.messages;
          if (store) { try { session = await store.save({ ...session, messages: history }); } catch { emit('warning', 'Não foi possível salvar o progresso na sessão; /continuar vale só nesta execução.'); } }
          emit('warning', 'Pedido interrompido. O progresso foi mantido: digite /continuar para retomar de onde parou (ou /new para descartar).');
        }
      }
      throw error;
    }
  };
  const localCommand = async prompt => {
    if (!prompt.startsWith('/')) return false;
    if (prompt === '/mapa' || prompt === '/mapa --salvar') {
      const map = await buildProjectMap(root);
      emit('system', map.markdown);
      if (prompt.endsWith('--salvar')) {
        if (tools.isReadOnly()) throw new Error('/mapa --salvar não grava em plan/somente leitura; o mapa foi só exibido.');
        const result = await tools.execute('write_file', { path: 'ORUS-MAPA.md', content: map.markdown });
        emit('system', result.cancelled ? 'Mapa não salvo (aprovação recusada).' : 'Mapa salvo em ORUS-MAPA.md (com aprovação manual).');
      }
      return true;
    }
    if (prompt === '/especificar' || prompt.startsWith('/especificar ')) {
      // Determinístico e offline: nenhuma chamada de API, nenhum token.
      let rest = prompt.slice('/especificar'.length).trim();
      const salvar = rest === '--salvar' || rest.startsWith('--salvar ');
      if (salvar) rest = rest.slice('--salvar'.length).trim();
      const spec = buildSpecification(rest);
      emit('system', spec);
      if (salvar) {
        if (tools.isReadOnly()) throw new Error('/especificar --salvar não grava em plan/somente leitura; a especificação foi só exibida.');
        const result = await tools.execute('write_file', { path: 'ESPECIFICACAO-TAREFA.md', content: spec });
        emit('system', result.cancelled ? 'Especificação não salva (aprovação recusada).' : 'Especificação salva em ESPECIFICACAO-TAREFA.md (com aprovação manual).');
      } else emit('system', 'Para gravar: /especificar --salvar <pedido>. Para executar: peça uma etapa por vez citando os critérios de aceite.');
      return true;
    }
    const [command, sub, arg, ...extra] = prompt.split(/\s+/);
    if (command === '/permissions') {
      if (sub) throw new Error('/permissions não aceita argumentos.');
      emit('system', JSON.stringify({ policy: permissionPolicy, auto: config.auto, mode: tools.mode, readOnly: tools.isReadOnly(), availableTools: tools.definitions.map(d => d.function.name), note: 'Política fixa nesta execução. ask exige sim, deny bloqueia. Sem isolamento de shell/testes.' }, null, 2)); return true;
    }
    if (command === '/context') {
      if (sub) throw new Error('/context não aceita argumentos.');
      const context = await loadProjectContext({ tools, enabled: config.projectContext, sanitize: runtime.sanitizeOperational });
      emit('system', JSON.stringify({ files: context.files, bytes: context.bytes, disabled: context.disabled, note: 'Somente arquivos da raiz; recarregados em cada pedido. Conteúdo não mostrado.' }, null, 2)); return true;
    }
    if (command === '/skills') {
      if (sub) throw new Error('/skills não aceita argumentos.');
      emit('system', skillStore ? JSON.stringify(skillStore.list(), null, 2) : 'Skills desativadas (--no-skills).'); return true;
    }
    if (command === '/provedores') {
      if (sub) throw new Error('/provedores não aceita argumentos.');
      emit('system', router ? JSON.stringify({ strategy: router.strategy, maxSwitches: router.maxSwitches, providers: router.status() }, null, 2) : 'Failover desativado; use --providers ARQUIVO.'); return true;
    }
    if (command === '/continuar') {
      if (sub) throw new Error('/continuar não aceita argumentos.');
      if (config.ciclo !== null) throw new Error('/continuar não existe em --ciclo.');
      if (!history.length) throw new Error('Nada para continuar: não há histórico nesta conversa.');
      history = compactHistoryForResume(completeHistory(history));
      emit('system', `Retomando com ${history.length} mensagens (histórico compactado; corpos antigos de ferramentas omitidos).`);
      await task(resumePrompt(lastEvidence), false); return true;
    }
    if (skillStore?.hasCommand(command.slice(1))) {
      const text = skillStore.expand(command.slice(1), prompt.slice(command.length));
      emit('system', `Comando /${command.slice(1)} expandido (${text.length} caracteres).`);
      await task(text, false); return true;
    }
    if (command === '/help') { emit('system', 'Comandos: /mapa [--salvar]; /especificar [--salvar] <pedido>; /continuar; /skills; /provedores; /mode plan|build; /session list|new|resume UUID (exige --sessions); /new; /init; /undo; /redo; /permissions; /context; /sair. Undo/redo somente edições gerenciadas nesta execução.'); return true; }
    if (command === '/mode') {
      if (arg || !['plan', 'build'].includes(sub)) throw new Error('Use /mode plan ou /mode build.');
      tools.setMode(sub);
      const label = tools.isReadOnly() ? 'PLAN / sem processos ou edições' : config.auto ? 'BUILD / AUTO explícito' : 'BUILD / confirmação manual';
      ui?.setContext({ mode: label, toolCount: tools.definitions.length });
      emit('system', `Modo: ${label}. ${tools.isReadOnly() ? 'Não edita nem executa processos.' : config.auto ? 'Atenção: --auto da CLI continua ativo.' : 'Toda edição/processo exige sim.'}`); return true;
    }
    if (command === '/undo' || command === '/redo') { if (sub) throw new Error('Undo/redo não aceita argumentos.'); emit('system', JSON.stringify(await tools[command.slice(1)]())); return true; }
    if (command === '/init') { if (sub) throw new Error('/init não aceita argumentos.'); const result = await initializeProject({ tools, approve: manualApprove, sanitize: runtime.sanitizeOperational, checkStop: runtime.checkStop, audit: record => runtime.log({ tool: 'project_init', args: {}, result: record, approval: record.status === 'initialized' ? 'manual' : 'denied' }) }); emit('system', JSON.stringify(result)); return true; }
    if (command === '/new' || command === '/session') {
      if (command === '/new' && sub) throw new Error('/new não aceita argumentos.');
      const action = command === '/new' ? 'new' : sub;
      if (!store && command === '/new') { history = []; lastEvidence = null; emit('system', 'Nova conversa em memória. Histórico de edições não foi alterado.'); return true; }
      if (!store) throw new Error('Persistência desativada. Reinicie com --sessions para autorizar armazenamento local.');
      if (extra.length || (action !== 'resume' && arg)) throw new Error('Use /session list, /session new ou /session resume UUID.');
      await runtime.checkStop();
      if (action === 'list') emit('system', JSON.stringify(await store.list(), null, 2));
      else if (action === 'new') { session = await store.save(await store.newSession()); history = []; lastEvidence = null; emit('system', `Nova sessão: ${session.id}. Histórico de edições desta execução permanece separado.`); }
      else if (action === 'resume' && arg) { const loaded = await store.load(arg); if (!loaded) throw new Error('Sessão não encontrada.'); session = loaded; history = runtime.redact(loaded.messages); emit('system', `Retomada: ${session.id}, ${history.length} mensagens. Modo/aprovações não foram alterados; undo/redo não é restaurado da sessão.`); }
      else throw new Error('Use /session list, /session new ou /session resume UUID.');
      return true;
    }
    throw new Error('Comando local desconhecido. Use /help; para caminhos use um pedido em linguagem natural.');
  };
  if (config.ciclo !== null) {
    const processRunner = createProcessRunner(root, { checkStop: runtime.checkStop });
    await runDaemon({ runtime, intervalSeconds: config.ciclo, taskFile: path.resolve(config.taskFile), maxCycles: config.umaVez ? 1 : Infinity,
      onError: error => { ui?.setStatus('Erro no ciclo / aguardando intervalo'); emit('error', `Ciclo com erro; próximo após o intervalo: ${error.message}`); },
      run: async ({ prompt, state, execution }) => {
        await runtime.checkStop();
        let observation = null;
        if (config.readOnly) {
          ui?.setStatus('Observação restrita pelo host');
          const observedProcess = async (program, args, options) => {
            await runtime.checkStop();
            const result = await processRunner(program, args, options);
            await runtime.log({ tool: 'observation_command', args: { program, argv: args }, result, approval: 'not_required' });
            return result;
          };
          observation = await collectObservation({ root, runProcess: observedProcess, checkStop: runtime.checkStop, redact: runtime.redact });
          await runtime.log({ tool: 'observation', args: { services: observation.services }, result: { warnings: observation.warnings }, approval: 'not_required' });
        }
        const alerts = evaluateObservation(observation);
        for (const alert of alerts) await runtime.log({ tool: 'alert', args: { service: alert.service, kind: alert.kind }, result: { detail: alert.detail }, approval: 'not_required' });
        const context = buildCycleContext({ execution, state, observation, now: new Date(), redact: runtime.redact });
        const result = await task(prompt + context);
        await runtime.checkStop();
        const hostSection = observation ? '\n\n' + summarizeObservation(observation, alerts, runtime.redact) + '\n' : '';
        const report = await runtime.writeReport((result.text || '# Orus\n\nO modelo não forneceu texto final.\n') + hostSection);
        await runtime.log({ tool: 'report', args: { path: report }, result: { written: report }, approval: 'not_required' });
        return { summary: `${result.text || '(sem texto final)'}\nAlertas do host: ${alerts.length}\nRelatório: ${report}` };
      },
    });
  } else if (config.prompt) { if (!await localCommand(config.prompt)) await task(config.prompt); }
  else if (!hasInput()) throw new Error('Sem terminal interativo: informe um pedido como argumento ou configure --ciclo.');
  else {
    while (true) {
      let prompt;
      try { prompt = (await question(ui ? 'Você > ' : '\nVocê > ')).trim(); }
      catch (error) { if (error.code === 'ERR_USE_AFTER_CLOSE') break; throw error; }
      if (['/sair', '/exit'].includes(prompt)) break;
      if (!prompt) continue;
      if (prompt.length > 24000) { emit('error', 'Pedido excede 24 mil caracteres.'); continue; }
      try { if (!await localCommand(prompt)) await task(prompt, false); }
      catch (error) { if (['EmergencyStop', 'SafetyError'].includes(error.name)) throw error; emit('error', `Erro: ${error.message}`); }
    }
  }
}
try { await main(); }
catch (error) {
  ui?.close(); ui = undefined;
  const message = clean(runtime ? runtime.redact(error.message) : error.message);
  if (error.name === 'EmergencyStop') { console.log(`Orus: ${message}`); if (!interrupted) process.exitCode = 0; }
  else { console.error(`Orus: ${message}`); process.exitCode = 1; }
} finally { ui?.close(); rl?.close(); }
