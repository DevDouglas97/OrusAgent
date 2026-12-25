import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runTask } from '../src/agent.mjs';
import { createTools } from '../src/tools.mjs';
import { createTaskReliability } from '../src/task-reliability.mjs';

const good = '*** Begin Patch\n*** Update File: README.md\n@@\n-antigo\n+novo\n*** End Patch';
const bad = good.replace('-antigo', '-inventado');
const call = (id, name, args) => ({ id: String(id), type: 'function', function: { name, arguments: JSON.stringify(args) } });
const message = calls => ({ message: { role: 'assistant', content: null, tool_calls: calls } });
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-reliability-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'README.md'), 'antigo\n');
  let approvals = 0;
  const tools = await createTools({ root, controlApprove: async () => { approvals++; return true; }, approve: async () => { approvals++; return true; } });
  return { root, tools, approvals: () => approvals };
}

test('patch idêntico recusado não executa novamente e encerra antes do limite geral', async t => {
  const f = await fixture(t); let requests = 0, executions = 0;
  const execute = f.tools.execute;
  f.tools.execute = (...a) => { executions++; return execute(...a); };
  await assert.rejects(runTask({ prompt: 'Atualize README', tools: f.tools, maxSteps: 20, onText() {}, request: async () => message([call(++requests, 'preview_patch', { patch: bad })]) }), e => {
    assert.equal(e.name, 'TaskLoopError');
    assert.equal(e.evidence.rejected_patch_attempts, 3);
    assert.deepEqual(e.evidence.written_files, []);
    assert.match(e.message, /não declarar conclusão/);
    return true;
  });
  assert.equal(requests, 3); assert.equal(executions, 1); assert.equal(f.approvals(), 0);
  assert.equal(await fs.readFile(path.join(f.root, 'README.md'), 'utf8'), 'antigo\n');
});

test('hunks diferentes mas inválidos também param em três tentativas', async t => {
  const f = await fixture(t); let requests = 0;
  await assert.rejects(runTask({ prompt: 'Atualize README', tools: f.tools, onText() {}, request: async () => message([call(++requests, 'preview_patch', { patch: bad.replace('inventado', `ausente${requests}`) })]) }), /Ciclo de patch interrompido/);
  assert.equal(requests, 3); assert.equal(f.approvals(), 0);
});

test('recuperação permite releitura, nova prévia válida e aplicação manual', async t => {
  const f = await fixture(t); let n = 0, id;
  const result = await runTask({ prompt: 'Atualize README', tools: f.tools, onText() {}, request: async messages => {
    n++;
    if (n === 1) return message([call(n, 'preview_patch', { patch: bad })]);
    if (n === 2) return message([call(n, 'read_file', { path: 'README.md' })]);
    if (n === 3) return message([call(n, 'preview_patch', { patch: good })]);
    if (n === 4) { id = JSON.parse(messages.at(-1).content).preview_id; return message([call(n, 'apply_patch', { preview_id: id, path: 'README.md' })]); }
    return { message: { role: 'assistant', content: 'Alteração feita; não executei testes.' } };
  } });
  assert.equal(n, 5); assert.equal(f.approvals(), 1);
  assert.deepEqual(result.evidence.written_files, ['README.md']);
  assert.equal(result.evidence.patch_recovery_required, false);
  assert.match(result.text, /REGISTRO LOCAL/); assert.match(result.text, /Testes: desatualizados/);
  assert.equal(await fs.readFile(path.join(f.root, 'README.md'), 'utf8'), 'novo\n');
});

for (const [name, args] of [['write_file', { path: 'README.md', content: 'bypass' }], ['replace_text', { path: 'README.md', old_text: 'antigo', new_text: 'bypass' }], ['run_command', { command: 'printf bypass > README.md' }], ['apply_patch', { preview_id: 'stale', path: 'README.md' }]]) {
  test(`prévia falha impede contorno com ${name}, inclusive na mesma rodada`, async t => {
    const f = await fixture(t); let n = 0;
    const r = await runTask({ prompt: 'Atualize README', tools: f.tools, onText() {}, request: async messages => {
      if (++n === 1) return message([call('bad', 'preview_patch', { patch: bad }), call('bypass', name, args)]);
      assert.equal(JSON.parse(messages.at(-1).content).executed, false);
      return { message: { role: 'assistant', content: 'Tudo concluído.' } };
    } });
    assert.equal(f.approvals(), 0); assert.equal(await fs.readFile(path.join(f.root, 'README.md'), 'utf8'), 'antigo\n');
    assert.match(r.text, /nenhum/); assert.match(r.text, /não declarar sucesso/);
  });
}

test('terceira recusa aborta ferramentas restantes da mesma rodada', async t => {
  const f = await fixture(t); let n = 0;
  await assert.rejects(runTask({ prompt: 'Atualize', tools: f.tools, onText() {}, request: async () => message([call(`bad${++n}`, 'preview_patch', { patch: bad }), ...(n === 3 ? [call('write', 'write_file', { path: 'README.md', content: 'errado' })] : [])]) }), /Ciclo de patch/);
  assert.equal(f.approvals(), 0);
});

test('limite de rodadas conserva escrita confirmada no erro e não executa última ação', async t => {
  const f = await fixture(t); let n = 0;
  await assert.rejects(runTask({ prompt: 'Atualize', tools: f.tools, maxSteps: 2, onText() {}, request: async () => message([call(++n, 'write_file', { path: 'README.md', content: `novo${n}` })]) }), e => {
    assert.deepEqual(e.evidence.written_files, ['README.md']); assert.match(e.message, /rodadas/); return true;
  });
  assert.equal(await fs.readFile(path.join(f.root, 'README.md'), 'utf8'), 'novo1');
});

test('registro distingue teste, sintaxe, falha, truncamento e invalida após escrita/shell', () => {
  const r = createTaskReliability();
  r.record('check_syntax', {}, { ok: true, code: 0 });
  assert.equal(r.evidence().tests, 'não executados');
  r.record('run_tests', {}, { ok: true, code: 0 }); assert.match(r.evidence().tests, /^aprovados/);
  r.record('write_file', {}, { written: 'a.mjs' }); assert.match(r.evidence().tests, /desatualizados/);
  r.record('run_tests', {}, { ok: true, code: 0, truncated: true }); assert.match(r.evidence().tests, /truncada/);
  r.record('run_tests', {}, { ok: false, code: 1 }); assert.match(r.evidence().tests, /falharam/);
  r.record('run_tests', {}, { ok: false, code: null, timedOut: true }); assert.equal(r.evidence().tests, 'timeout');
  r.record('run_tests', {}, { cancelled: true }); assert.match(r.evidence().tests, /recusados/);
  r.record('run_tests', {}, { ok: true, code: 0 });
  r.record('run_command', {}, { code: 0 }); assert.match(r.evidence().tests, /não certificados/);
});

test('cinco falhas totais encerram mesmo alternadas com prévias válidas', () => {
  const r = createTaskReliability();
  for (let i = 0; i < 5; i++) { r.record('preview_patch', { patch: `bad${i}` }, { error: 'invalid' }); if (i < 4) r.record('preview_patch', { patch: 'valid' }, { preview_id: `p${i}`, plan_id: 'plan', file_statuses: [] }); }
  assert.equal(r.exhausted(), true);
});

test('erro de auditoria após commit é fatal e preserva escrita no registro', async () => {
  const tools = { definitions: [], execute: async () => { const e = new Error('auditoria'); Object.assign(e, { name: 'PatchCommittedAuditError', applied: true, written: 'a.txt' }); throw e; } };
  await assert.rejects(runTask({ prompt: 'teste', tools, onText() {}, request: async () => message([call('commit', 'apply_patch', {})]) }), e => e.name === 'PatchCommittedAuditError' && e.evidence.written_files[0] === 'a.txt');
});

test('erro de API após escrita mantém evidências sem nova requisição', async t => {
  const f = await fixture(t); let n = 0;
  await assert.rejects(runTask({ prompt: 'Atualize', tools: f.tools, onText() {}, request: async () => { if (++n === 1) return message([call('write', 'write_file', { path: 'README.md', content: 'novo' })]); throw new Error('API indisponível'); } }), e => e.evidence.written_files[0] === 'README.md');
  assert.equal(n, 2);
});

test('trocar patch por alias não executa novamente texto já recusado', () => {
  const r = createTaskReliability(); r.record('preview_patch', { patch: bad }, { error: 'invalid' });
  assert.equal(r.before('preview_patch', { patch_bytes: bad }).executed, false);
});

test('prévia válida não libera escrita direta nem shell após recusa anterior', () => {
  const r = createTaskReliability(); r.record('preview_patch', { patch: bad }, { error: 'invalid' });
  assert.equal(r.before('run_tests', { paths: ['a.test.mjs'] }).executed, false);
  assert.equal(r.before('check_syntax', { path: 'a.mjs' }).executed, false);
  r.record('preview_patch', { patch: good }, { preview_id: 'p', plan_id: 'plan', file_statuses: [] });
  assert.equal(r.evidence().patch_recovery_required, false);
  for (const name of ['write_file', 'replace_text', 'run_command']) assert.equal(r.before(name, {}).executed, false);
  assert.equal(r.before('apply_patch', { preview_id: 'p', path: 'README.md' }), null);
  assert.equal(r.before('run_tests', { paths: ['a.test.mjs'] }), null);
});

test('resultado fraco de prévia não libera recuperação', () => {
  const r = createTaskReliability(); r.record('preview_patch', { patch: bad }, { error: 'invalid' });
  r.record('preview_patch', { patch: good }, { preview_id: 'p' });
  assert.equal(r.evidence().patch_recovery_required, true);
});

test('registro mantém falha de um alvo mesmo quando outro alvo passa', () => {
  const r = createTaskReliability();
  r.record('run_tests', { paths: ['a.test.mjs'] }, { ok: false, code: 1 });
  r.record('run_tests', { paths: ['b.test.mjs'] }, { ok: true, code: 0 });
  assert.equal(r.evidence().test_runs.length, 2);
  assert.match(r.summary(), /Teste \[a.test.mjs\]: falharam/);
  assert.match(r.summary(), /Teste \[b.test.mjs\]: aprovados/);
  r.record('write_file', {}, { written: 'a.mjs' });
  assert.equal(r.evidence().test_runs.every(r => r.stale), true);
});

test('narração falsa não é resposta confirmada quando recuperação segue pendente', async t => {
  const f = await fixture(t); let n = 0; const texts = [];
  const r = await runTask({ prompt: 'Atualize', tools: f.tools, onText: text => texts.push(text), request: async () => ++n === 1 ? message([call('bad', 'preview_patch', { patch: bad })]) : { message: { role: 'assistant', content: 'Tudo concluído.' } } });
  assert.equal(r.status, 'incomplete'); assert.equal(r.modelText, 'Tudo concluído.');
  assert.doesNotMatch(r.text, /Tudo concluído/); assert.doesNotMatch(texts.join('\n'), /Tudo concluído/);
  assert.match(r.text, /Pedido incompleto/);
});
