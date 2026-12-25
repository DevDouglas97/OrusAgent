// Recursos de homelab determinísticos: nada aqui depende do modelo. Alertas, resumo
// de serviços, verificação de instalação e leitura local de relatórios.
import fsDefault from 'node:fs';
import path from 'node:path';
import { OBSERVATION_METHOD } from './cycle-context.mjs';

const SHOW_KEYS = ['Id', 'ActiveState', 'SubState', 'Result'];
const REPORT_NAME = /^\d{4}-\d{2}-\d{2}-\d{4}\.md$/;
const LOG_LIMIT = 2 * 1024 * 1024;

export function parseSystemctlShow(output = '') {
  const out = {};
  for (const line of String(output).split(/\r?\n/)) {
    const match = /^([A-Za-z]+)=(.*)$/.exec(line.trim());
    if (match && SHOW_KEYS.includes(match[1])) out[match[1]] = match[2];
  }
  return out;
}

// Regras fixas sobre a coleta. O modelo nunca decide se um serviço está fora do ar.
export function evaluateObservation(observation) {
  const alerts = [];
  if (!observation || !Array.isArray(observation.observations)) return alerts;
  for (const item of observation.observations) {
    const service = item.service;
    const status = item.status ?? {};
    const journal = item.journal ?? {};
    if (status.error || status.code !== 0 || status.signal || status.timedOut) {
      alerts.push({ service, kind: 'coleta_systemctl_falhou', detail: status.error ? 'erro de execução' : `código ${status.code ?? 'indisponível'}` });
    } else {
      const parsed = parseSystemctlShow(status.output);
      if (parsed.ActiveState !== 'active') alerts.push({ service, kind: 'servico_nao_ativo', detail: `${parsed.ActiveState ?? 'desconhecido'}/${parsed.SubState ?? '?'}` });
      if (parsed.Result && parsed.Result !== 'success') alerts.push({ service, kind: 'resultado_nao_success', detail: parsed.Result });
    }
    if (journal.error || journal.code !== 0 || journal.signal || journal.timedOut) {
      alerts.push({ service, kind: 'coleta_journal_falhou', detail: journal.error ? 'erro de execução' : `código ${journal.code ?? 'indisponível'}` });
    }
  }
  return alerts;
}

const cell = value => String(value).replace(/[|\r\n]/g, ' ').slice(0, 120);

export function summarizeObservation(observation, alerts = evaluateObservation(observation), redact = value => value) {
  const lines = ['## Dados do host (determinísticos, sem o modelo)', ''];
  const items = Array.isArray(observation?.observations) ? observation.observations : [];
  if (!items.length) {
    lines.push(`Nenhum serviço coletado. ${cell(observation?.warnings?.[0] ?? 'Lista de serviços ausente.')}`);
  } else {
    lines.push('| Serviço | ActiveState | SubState | Result | Linhas de journal | Código systemctl/journal |', '|---|---|---|---|---|---|');
    for (const item of items) {
      const parsed = parseSystemctlShow(item.status?.output);
      const journalLines = typeof item.journal?.output === 'string' ? item.journal.output.split('\n').filter(Boolean).length : 0;
      lines.push(`| ${cell(item.service)} | ${cell(parsed.ActiveState ?? '—')} | ${cell(parsed.SubState ?? '—')} | ${cell(parsed.Result ?? '—')} | ${journalLines} | ${cell(item.status?.code ?? 'n/d')}/${cell(item.journal?.code ?? 'n/d')} |`);
    }
  }
  lines.push('', alerts.length ? `Alertas: ${alerts.length}` : 'Alertas: nenhum');
  for (const alert of alerts) lines.push(`- ${cell(alert.service)}: ${alert.kind} (${cell(alert.detail)})`);
  lines.push('', `Método: ${OBSERVATION_METHOD}`);
  return redact(lines.join('\n'));
}

// Fatos do host lidos com permissão mínima. Nunca retorna o valor de segredos, só tamanhos.
export function gatherHomelabFacts({ root, fs = fsDefault, uid = process.getuid?.(), gids = process.getgroups?.() ?? [], nodeVersion = process.versions.node, envFile = '/etc/orus/orus.env', unitDir = '/etc/systemd/system', groupFile = '/etc/group' } = {}) {
  const facts = { uid, gids, nodeMajor: Number(String(nodeVersion).split('.')[0]), journalGid: null, env: null, units: { observa: false, melhorias: false }, servicos: null };
  try {
    const group = fs.readFileSync(groupFile, 'utf8').split('\n').find(line => line.startsWith('systemd-journal:'));
    if (group) facts.journalGid = Number(group.split(':')[2]);
  } catch { /* sem /etc/group legível: o aviso é emitido pela checagem */ }
  try {
    const stat = fs.statSync(envFile);
    const env = { exists: true, mode: stat.mode & 0o777, keyLength: null, hasModel: null, readable: true };
    try {
      const text = fs.readFileSync(envFile, 'utf8');
      const key = /^ORUS_API_KEY=(.*)$/m.exec(text)?.[1]?.trim() ?? '';
      env.keyLength = key.length;
      env.hasModel = /^ORUS_MODEL=\S+/m.test(text);
    } catch { env.readable = false; }
    facts.env = env;
  } catch { facts.env = { exists: false }; }
  facts.units.observa = fs.existsSync(path.join(unitDir, 'orus-observa.service'));
  facts.units.melhorias = fs.existsSync(path.join(unitDir, 'orus-melhorias.service'));
  try {
    const text = fs.readFileSync(path.join(root, 'servicos.txt'), 'utf8');
    const valid = text.split(/\r?\n/).map(line => line.trim()).filter(line => /^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,127}\.service$/.test(line));
    facts.servicos = { exists: true, count: new Set(valid).size };
  } catch { facts.servicos = { exists: false, count: 0 }; }
  return facts;
}

export function checkHomelab(facts) {
  const checks = [];
  const add = (level, item, detail) => checks.push({ level, item, detail });
  add(facts.uid === 0 ? 'FALHA' : 'OK', 'usuário', facts.uid === 0 ? 'rodando como root; --auto e --ciclo serão recusados' : `uid ${facts.uid ?? 'indisponível'}, sem root`);
  add(facts.nodeMajor >= 22 ? 'OK' : 'FALHA', 'Node.js', facts.nodeMajor >= 22 ? `versão principal ${facts.nodeMajor}` : `versão principal ${facts.nodeMajor}; é necessário 22 ou mais novo`);
  if (facts.journalGid == null) add('AVISO', 'grupo systemd-journal', 'grupo não encontrado neste host');
  else if (facts.gids.includes(facts.journalGid)) add('OK', 'grupo systemd-journal', 'usuário pertence ao grupo');
  else add('AVISO', 'grupo systemd-journal', 'fora do grupo: o observador marcará serviços como não verificáveis');
  const env = facts.env;
  if (!env?.exists) add('AVISO', '/etc/orus/orus.env', 'ausente; necessário apenas para o serviço');
  else {
    if (env.mode & 0o077) add('AVISO', 'permissões de orus.env', `modo ${env.mode.toString(8)}; use chmod 600`);
    else add('OK', 'permissões de orus.env', `modo ${env.mode.toString(8)}`);
    if (!env.readable) add('OK', 'conteúdo de orus.env', 'não legível por este usuário (esperado com dono root e modo 600)');
    else if (!env.keyLength) add('FALHA', 'ORUS_API_KEY', 'vazia no arquivo');
    else add('OK', 'ORUS_API_KEY', `preenchida (${env.keyLength} caracteres, valor não exibido)`);
    if (env.readable) add(env.hasModel ? 'OK' : 'FALHA', 'ORUS_MODEL', env.hasModel ? 'definido' : 'ausente no arquivo');
  }
  const servicos = facts.servicos;
  if (!servicos?.exists) add('AVISO', 'servicos.txt', 'ausente no projeto; coleta fica pendente');
  else if (!servicos.count) add('AVISO', 'servicos.txt', 'sem nomes .service válidos; coleta fica pendente');
  else add('OK', 'servicos.txt', `${servicos.count} serviço(s) válidos`);
  add(facts.units.observa ? 'OK' : 'AVISO', 'unit orus-observa', facts.units.observa ? 'instalada' : 'não instalada');
  add(facts.units.melhorias ? 'OK' : 'AVISO', 'unit orus-melhorias', facts.units.melhorias ? 'instalada (confirme que está desativada até revisão)' : 'não instalada');
  return { checks, failures: checks.filter(c => c.level === 'FALHA').length };
}

export function readLocalHistory({ root, limit = 5, fs = fsDefault }) {
  const reportsDir = path.join(root, '.orus', 'relatorios');
  const reports = [];
  try {
    if (!fs.lstatSync(reportsDir).isDirectory()) return { reports, alerts: [], note: 'pasta de relatórios não é diretório' };
    for (const name of fs.readdirSync(reportsDir).filter(n => REPORT_NAME.test(n)).sort().reverse().slice(0, limit)) {
      const stat = fs.lstatSync(path.join(reportsDir, name));
      if (stat.isFile() && !stat.isSymbolicLink()) reports.push({ name, bytes: stat.size });
    }
  } catch { /* sem pasta de relatórios ainda */ }
  const alerts = [];
  try {
    const logFile = path.join(root, '.orus', 'logs', 'acoes.jsonl');
    const stat = fs.lstatSync(logFile);
    if (stat.isFile() && !stat.isSymbolicLink() && stat.size <= LOG_LIMIT) {
      for (const line of fs.readFileSync(logFile, 'utf8').split('\n')) {
        if (!line.includes('"tool":"alert"')) continue;
        try { const row = JSON.parse(line); alerts.push({ timestamp: row.timestamp, service: row.args?.service, kind: row.args?.kind, detail: row.result?.detail }); } catch { /* linha inválida */ }
      }
    }
  } catch { /* sem log ainda */ }
  return { reports, alerts: alerts.slice(-limit) };
}

export function formatLocalHistory(view) {
  const lines = ['Relatórios recentes (mais novo primeiro):'];
  if (!view.reports.length) lines.push('  nenhum');
  for (const report of view.reports) lines.push(`  .orus/relatorios/${report.name} (${report.bytes} bytes)`);
  lines.push('', 'Alertas recentes:');
  if (!view.alerts.length) lines.push('  nenhum');
  for (const alert of view.alerts) lines.push(`  ${alert.timestamp} ${alert.service}: ${alert.kind} (${alert.detail})`);
  return lines.join('\n');
}
