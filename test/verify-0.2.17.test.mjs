import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { extractImports, checkImports, scanSecrets, warningsFor } from '../src/verify.mjs';
import { classifyPatchRejection, createTaskReliability } from '../src/task-reliability.mjs';
import { compactHistoryForResume, resumePrompt } from '../src/resume.mjs';
import { createTools } from '../src/tools.mjs';
import { runTask } from '../src/agent.mjs';

test('imports: require/import/escopo/builtin/relativo', () => {
  const code = "const a=require('express');const b=require('./local');const fs=require('node:fs');import x from '@org/pacote/sub';import('dinamico');";
  assert.deepEqual(extractImports(code), ['express', './local', 'node:fs', '@org/pacote/sub', 'dinamico']);
  const alerts = checkImports(code, { dependencies: { express: '1' }, devDependencies: { '@org/pacote': '1' } });
  assert.deepEqual(alerts.map(a => a.package), ['dinamico']);
});

test('bcrypt sem dependência gera alerta nativo + ausente; bcryptjs não', () => {
  const alerts = checkImports("const b=require('bcrypt');", { dependencies: {} });
  assert.deepEqual(alerts.map(a => a.type).sort(), ['missing-dependency', 'native-package']);
  assert.match(alerts.find(a => a.type === 'native-package').message, /bcryptjs/);
  assert.equal(checkImports("const b=require('bcryptjs');", { dependencies: { bcryptjs: '1' } }).length, 0);
  assert.equal(checkImports("const b=require('bcrypt');", { dependencies: { bcrypt: '1' } }).length, 1);
});

test('segredo literal alerta sem exibir valor; env e placeholder não', () => {
  const alerts = scanSecrets("const password = 'admin123';\nconst s = process.env.SENHA;\nconst secret = 'changeme';");
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].line, 1);
  assert.ok(!JSON.stringify(alerts).includes('admin123'));
});

test('classificação formato × conflito', () => {
  assert.equal(classifyPatchRejection('Malformed hunk line (linha 4 do patch)'), 'format');
  assert.equal(classifyPatchRejection('Invalid patch envelope'), 'format');
  assert.equal(classifyPatchRejection('Hunk context not found'), 'conflict');
  assert.equal(classifyPatchRejection('Conflito: alvo da prévia mudou'), 'conflict');
});

test('formato libera replace_text e bloqueia patch na 2ª; conflito bloqueia escrita direta', () => {
  const r = createTaskReliability();
  r.record('preview_patch', { patch: 'a' }, { error: 'Malformed hunk line' });
  assert.equal(r.before('replace_text', {}), null);
  r.record('preview_patch', { patch: 'b' }, { error: 'Malformed hunk line' });
  assert.equal(r.before('preview_patch', { patch: 'c' }).patch_format_blocked, true);
  assert.equal(r.evidence().patch_format_rejections, 2);
  const r2 = createTaskReliability();
  r2.record('preview_patch', { patch: 'a' }, { error: 'Hunk context not found' });
  assert.equal(r2.before('replace_text', {}).executed, false);
});

test('compactação de retomada mantém pareamento e encolhe', () => {
  const big = JSON.stringify({ path: 'a.js', content: 'x'.repeat(5000) });
  const history = [
    { role: 'user', content: 'faça' },
    { role: 'assistant', content: null, tool_calls: [{ id: '1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: '1', content: big },
  ];
  const compact = compactHistoryForResume(history);
  assert.ok(JSON.stringify(compact).length < 1000);
  assert.equal(compact[2].tool_call_id, '1');
  assert.match(resumePrompt({ written_files: ['a.js'], pending_by_plan: [['b.js']], tests: 'não executados', syntax: 'ok' }), /a\.js/);
});

async function fixture(t, files = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-0217-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(root, name), content);
  const confirms = [];
  const tools = await createTools({ root, approve: async d => { confirms.push(d); return true; }, controlApprove: async d => { confirms.push(d); return true; } });
  return { root, tools, confirms };
}

test('write_file mostra alerta na confirmação e verifica sintaxe pelo host', async t => {
  const f = await fixture(t, { 'package.json': '{"dependencies":{}}' });
  const bad = await f.tools.execute('write_file', { path: 'server.js', content: "const b = require('bcrypt');\nconst password = 'admin123';\n" });
  assert.ok(f.confirms.join('\n').includes('ALERTAS DO HOST'));
  assert.ok(!JSON.stringify(bad.warnings).includes('admin123'));
  assert.equal(bad.verification.syntax.ok, true);
  const broken = await f.tools.execute('write_file', { path: 'quebrado.js', content: 'const = ;\n' });
  assert.equal(broken.verification.syntax.ok, false);
  const md = await f.tools.execute('write_file', { path: 'nota.md', content: 'oi\n' });
  assert.equal(md.verification, undefined);
});

test('patch com bcrypt alerta na prévia; apply verifica sintaxe', async t => {
  const f = await fixture(t, { 'package.json': '{"dependencies":{}}', 'a.js': 'const x = 1;\n' });
  const patch = '*** Begin Patch\n*** Update File: a.js\n@@\n-const x = 1;\n+const b = require(\'bcrypt\');\n*** End Patch';
  const preview = await f.tools.execute('preview_patch', { patch });
  assert.ok(preview.warnings.length >= 2);
  const applied = await f.tools.execute('apply_patch', { preview_id: preview.preview_id, path: 'a.js' });
  assert.equal(applied.verification.syntax.ok, true);
});

test('modelo que declara pronto com sintaxe quebrada termina incompleto', async t => {
  const f = await fixture(t);
  const call = (id, name, args) => ({ id: String(id), type: 'function', function: { name, arguments: JSON.stringify(args) } });
  let step = 0;
  const result = await runTask({ prompt: 'crie', tools: f.tools, onText() {}, request: async () => {
    step++;
    if (step === 1) return { message: { role: 'assistant', content: null, tool_calls: [call(1, 'write_file', { path: 'x.js', content: 'const = ;\n' })] } };
    return { message: { role: 'assistant', content: 'Pronto, concluído!' } };
  } });
  assert.equal(result.status, 'incomplete');
  assert.equal(result.evidence.syntax_failed, true);
});
