import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseSystemctlShow, evaluateObservation, summarizeObservation, gatherHomelabFacts, checkHomelab, readLocalHistory, formatLocalHistory } from '../src/homelab.mjs';
import { parseArgs } from '../src/config.mjs';
import { createRedactor } from '../src/runtime.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GOOD_STATUS = { code: 0, output: 'Id=ssh.service\nActiveState=active\nSubState=running\nResult=success\n' };
const GOOD_JOURNAL = { code: 0, output: '2026-10-22T10:00:00 host sshd[1]: ok\n' };

test('parseSystemctlShow lê só as chaves esperadas', () => {
  assert.deepEqual(parseSystemctlShow('Id=x.service\nActiveState=failed\nSubState=failed\nResult=exit-code\nMainPID=9\n'), { Id: 'x.service', ActiveState: 'failed', SubState: 'failed', Result: 'exit-code' });
});

test('evaluateObservation gera alertas fixos sem depender do modelo', () => {
  const observation = { observations: [
    { service: 'ssh.service', status: GOOD_STATUS, journal: GOOD_JOURNAL },
    { service: 'cron.service', status: { code: 0, output: 'ActiveState=inactive\nSubState=dead\nResult=success\n' }, journal: GOOD_JOURNAL },
    { service: 'nginx.service', status: { code: 0, output: 'ActiveState=active\nSubState=running\nResult=exit-code\n' }, journal: { code: 1, output: '' } },
    { service: 'docker.service', status: { code: null, signal: 'SIGKILL', timedOut: true, output: '' }, journal: GOOD_JOURNAL },
  ] };
  const alerts = evaluateObservation(observation).map(a => `${a.service}:${a.kind}`);
  assert.deepEqual(alerts, [
    'cron.service:servico_nao_ativo',
    'nginx.service:resultado_nao_success',
    'nginx.service:coleta_journal_falhou',
    'docker.service:coleta_systemctl_falhou',
  ]);
  assert.deepEqual(evaluateObservation({ observations: [{ service: 'ssh.service', status: GOOD_STATUS, journal: GOOD_JOURNAL }] }), []);
  assert.deepEqual(evaluateObservation(null), []);
});

test('resumo determinístico lista estado, linhas de journal e alertas', () => {
  const observation = { observations: [
    { service: 'ssh.service', status: GOOD_STATUS, journal: GOOD_JOURNAL },
    { service: 'cron.service', status: { code: 0, output: 'ActiveState=failed\nSubState=failed\nResult=exit-code\n' }, journal: { code: 0, output: '' } },
  ] };
  const alerts = evaluateObservation(observation);
  const text = summarizeObservation(observation, alerts);
  assert.match(text, /\| ssh\.service \| active \| running \| success \| 1 \| 0\/0 \|/);
  assert.match(text, /\| cron\.service \| failed \| failed \| exit-code \| 0 \| 0\/0 \|/);
  assert.match(text, /Alertas: 2/);
  assert.match(text, /cron\.service: servico_nao_ativo \(failed\/failed\)/);
  assert.match(text, /Método: systemctl show/);
});

test('resumo sem serviços informa pendência e não inventa estado', () => {
  const text = summarizeObservation({ observations: [], warnings: ['Lista de serviços pendente: servicos.txt não encontrado.'] });
  assert.match(text, /Nenhum serviço coletado\. Lista de serviços pendente/);
  assert.doesNotMatch(text, /\| ssh/);
});

test('resumo aplica a redação recebida', () => {
  const redact = createRedactor(['segredo-longo-123']);
  const text = summarizeObservation({ observations: [{ service: 'ssh.service', status: { code: 0, output: 'ActiveState=active\nSubState=running\nResult=success\nSegredo=segredo-longo-123' }, journal: GOOD_JOURNAL }] }, [], redact);
  assert.ok(!text.includes('segredo-longo-123'));
});

test('checkHomelab aponta root, chave vazia e ausência de units sem exibir segredo', () => {
  const facts = { uid: 0, gids: [0], nodeMajor: 22, journalGid: 999, env: { exists: true, mode: 0o600, readable: true, keyLength: 0, hasModel: true }, units: { observa: false, melhorias: false }, servicos: { exists: true, count: 2 } };
  const { checks, failures } = checkHomelab(facts);
  assert.equal(failures, 2);
  assert.ok(checks.find(c => c.item === 'usuário' && c.level === 'FALHA'));
  assert.ok(checks.find(c => c.item === 'ORUS_API_KEY' && c.level === 'FALHA'));
  assert.ok(checks.find(c => c.item === 'unit orus-observa' && c.level === 'AVISO'));
});

test('checkHomelab com instalação correta não tem falhas e mostra só o tamanho da chave', () => {
  const facts = { uid: 1000, gids: [1000, 999], nodeMajor: 22, journalGid: 999, env: { exists: true, mode: 0o600, readable: true, keyLength: 70, hasModel: true }, units: { observa: true, melhorias: true }, servicos: { exists: true, count: 2 } };
  const { checks, failures } = checkHomelab(facts);
  assert.equal(failures, 0);
  const key = checks.find(c => c.item === 'ORUS_API_KEY');
  assert.match(key.detail, /70 caracteres, valor não exibido/);
});

test('checkHomelab avisa sobre permissões amplas e Node antigo', () => {
  const facts = { uid: 1000, gids: [1000], nodeMajor: 20, journalGid: 999, env: { exists: true, mode: 0o644, readable: true, keyLength: 5, hasModel: false }, units: { observa: false, melhorias: false }, servicos: { exists: false, count: 0 } };
  const { checks, failures } = checkHomelab(facts);
  assert.equal(failures, 2);
  assert.ok(checks.find(c => c.item === 'permissões de orus.env' && c.level === 'AVISO'));
});

test('gatherHomelabFacts lê arquivos fornecidos sem tocar o sistema', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orus-homelab-'));
  try {
    const envFile = path.join(dir, 'orus.env');
    fs.writeFileSync(envFile, 'ORUS_API_KEY=abcdefghij\nORUS_MODEL=modelo-x\n', { mode: 0o600 });
    fs.writeFileSync(path.join(dir, 'servicos.txt'), 'ssh.service\n# comentario\nlixo\ncron.service\nssh.service\n');
    fs.writeFileSync(path.join(dir, 'group'), 'systemd-journal:x:999:\n');
    const facts = gatherHomelabFacts({ root: dir, uid: 1000, gids: [1000, 999], nodeVersion: '22.22.1', envFile, unitDir: dir, groupFile: path.join(dir, 'group') });
    assert.equal(facts.journalGid, 999);
    assert.equal(facts.env.keyLength, 10);
    assert.equal(facts.env.hasModel, true);
    assert.equal(facts.servicos.count, 2);
    assert.equal(facts.units.observa, false);
    assert.equal(JSON.stringify(facts).includes('abcdefghij'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('readLocalHistory lista relatórios e alertas, ignorando arquivos fora do padrão', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orus-history-'));
  try {
    fs.mkdirSync(path.join(dir, '.orus', 'relatorios'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.orus', 'logs'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.orus', 'relatorios', '2026-10-21-1915.md'), 'a');
    fs.writeFileSync(path.join(dir, '.orus', 'relatorios', '2026-10-22-0045.md'), 'bb');
    fs.writeFileSync(path.join(dir, '.orus', 'relatorios', 'anotacao.md'), 'ignorado');
    fs.writeFileSync(path.join(dir, '.orus', 'logs', 'acoes.jsonl'), [
      JSON.stringify({ timestamp: 't1', tool: 'list_files', args: {}, result: {} }),
      JSON.stringify({ timestamp: 't2', tool: 'alert', args: { service: 'cron.service', kind: 'servico_nao_ativo' }, result: { detail: 'failed/failed' } }),
      'linha quebrada {',
    ].join('\n') + '\n');
    const view = readLocalHistory({ root: dir, limit: 5 });
    assert.deepEqual(view.reports.map(r => r.name), ['2026-10-22-0045.md', '2026-10-21-1915.md']);
    assert.deepEqual(view.alerts.map(a => a.kind), ['servico_nao_ativo']);
    assert.match(formatLocalHistory(view), /cron\.service: servico_nao_ativo \(failed\/failed\)/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('readLocalHistory sem pasta de relatórios responde vazio, sem criar nada', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orus-empty-'));
  try {
    const view = readLocalHistory({ root: dir });
    assert.deepEqual(view, { reports: [], alerts: [] });
    assert.equal(fs.existsSync(path.join(dir, '.orus')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('parseArgs aceita --verificar-homelab, --relatorios e --limite com limites', () => {
  assert.equal(parseArgs(['--verificar-homelab']).action, 'homelab-check');
  assert.equal(parseArgs(['--relatorios']).action, 'reports');
  assert.equal(parseArgs(['--relatorios']).limite, 5);
  assert.equal(parseArgs(['--relatorios', '--limite', '12']).limite, 12);
  assert.throws(() => parseArgs(['--relatorios', '--limite', '0']), /1 a 50/);
  assert.throws(() => parseArgs(['--relatorios', '--limite', '51']), /1 a 50/);
});

test('CLI --relatorios e --verificar-homelab rodam offline e não criam .orus', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orus-cli-'));
  try {
    const bin = path.join(ROOT, 'bin/orus.mjs');
    const env = { PATH: process.env.PATH };
    const rel = spawnSync(process.execPath, [bin, '--project', dir, '--relatorios'], { encoding: 'utf8', env });
    assert.equal(rel.status, 0, rel.stderr);
    assert.match(rel.stdout, /Relatórios recentes/);
    assert.equal(fs.existsSync(path.join(dir, '.orus')), false);
    const check = spawnSync(process.execPath, [bin, '--project', dir, '--verificar-homelab'], { encoding: 'utf8', env });
    assert.match(check.stdout, /\[AVISO\] servicos\.txt/);
    assert.equal(fs.existsSync(path.join(dir, '.orus')), false);
    assert.equal(check.status, process.getuid?.() === 0 ? 1 : check.status, 'como root deve haver FALHA');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('bin liga alertas e seção do host ao ciclo, sem alterar a parada e a aprovação', () => {
  const bin = fs.readFileSync(path.join(ROOT, 'bin/orus.mjs'), 'utf8');
  assert.match(bin, /tool: 'alert'/);
  assert.match(bin, /summarizeObservation\(observation, alerts, runtime\.redact\)/);
  assert.match(bin, /assertNotRoot\(process\.getuid\?\.\(\)\)/);
});
