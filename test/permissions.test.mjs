import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTools } from '../src/tools.mjs';
import { validatePermissionPolicy, permissionFor, loadPermissionPolicy } from '../src/permissions.mjs';

test('schema restrito, precedence and immutable clone', async () => {
 const src={version:1,tools:{'*':'ask',read_file:'deny'}}; const p=validatePermissionPolicy(src); src.tools.read_file='ask';
 assert.equal(permissionFor(p,'read_file'),'deny'); assert.equal(permissionFor(p,'write_file'),'ask');
 for(const bad of [{version:1,tools:{x:'allow'}},{version:2,tools:{}},{version:1,tools:{},extra:1}]) assert.throws(()=>validatePermissionPolicy(bad));
});
test('deny overrides automatic; ask uses control approval; read only survives', async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'perm-')); await fs.writeFile(path.join(root,'x'),'x');
 const audits=[]; let controlled=0, auto=0;
 const t=await createTools({root,permissionPolicy:{version:1,tools:{read_file:'deny',write_file:'ask'}},approvalMode:'automatic',approve:async()=>{auto++;return true},controlApprove:async()=>{controlled++;return true},audit:async e=>audits.push(e)});
 assert(!t.definitions.some(d=>d.function.name==='read_file'));
 await assert.rejects(t.execute('read_file',{path:'x'})); assert.equal(audits.at(-1).approval,'denied');
 await t.execute('write_file',{path:'y',content:'y'}); assert.equal(controlled,1); assert.equal(auto,0);
 const r=await createTools({root,mode:'plan',permissionPolicy:{version:1,tools:{'*':'deny'}}}); assert.equal(r.definitions.some(d=>d.function.name==='read_file'),false);
 await fs.rm(root,{recursive:true,force:true});
});
test('policy load via tool read_file and rejects paths outside project', async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'perm-')); await fs.writeFile(path.join(root,'p.json'),'{"version":1,"tools":{"*":"deny"}}');
 const t=await createTools({root}); assert.equal((await loadPermissionPolicy({tools:t,file:'p.json'})).tools['*'],'deny');
 await assert.rejects(loadPermissionPolicy({tools:t,file:'../outside'})); await fs.rm(root,{recursive:true,force:true});
});

test('schema rejects every unknown policy tool and accepts all twelve', () => {
 const names=['list_files','read_file','write_file','replace_text','run_command','find_files','search_text','read_lines','preview_edit','project_info','check_syntax','run_tests'];
 for(const name of names) assert.doesNotThrow(()=>validatePermissionPolicy({version:1,tools:{[name]:'deny'}}));
 assert.doesNotThrow(()=>validatePermissionPolicy({version:1,tools:{'*':'ask'}}));
 assert.throws(()=>validatePermissionPolicy({version:1,tools:{unknown:'deny'}}));
});
test('inspection ask approval and refusal are audited; unknown rejected', async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'perm-')); await fs.writeFile(path.join(root,'x'),'x');
 const audits=[]; let detail=''; const t=await createTools({root,permissionPolicy:{version:1,tools:{list_files:'ask'}},controlApprove:async d=>{detail=d;return true},audit:async e=>audits.push(e)});
 await t.execute('list_files',{path:'.'}); assert.match(detail,/list_files/); assert.match(detail,/"path":"\."/); assert.equal(audits.at(-1).approval,'manual');
 const no=await createTools({root,permissionPolicy:{version:1,tools:{read_file:'ask'}},controlApprove:async()=>false,audit:async e=>audits.push(e)});
 assert.deepEqual(await no.execute('read_file',{path:'x'}),{cancelled:true}); assert.equal(audits.at(-1).approval,'denied');
 await assert.rejects(t.execute('not_a_tool',{}),/desconhecida/); await fs.rm(root,{recursive:true,force:true});
});
test('deny applies to all twelve; init ask host-approved but deny blocks; replay checks stop first', async()=>{
 const names=['list_files','read_file','write_file','replace_text','run_command','find_files','search_text','read_lines','preview_edit','project_info','check_syntax','run_tests'];
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'perm-')); const audits=[];
 const denied=await createTools({root,permissionPolicy:{version:1,tools:Object.fromEntries(names.map(n=>[n,'deny']))},audit:async e=>audits.push(e)});
 for(const n of names) await assert.rejects(denied.execute(n,{}),/negada/); assert.equal(audits.length,names.length);
 const init=await createTools({root,permissionPolicy:{version:1,tools:{write_file:'ask'}},controlApprove:async()=>false}); assert.deepEqual(await init.initializeInstruction('hello'),{written:'ORUS.md',backup:null});
 const initDenied=await createTools({root,permissionPolicy:{version:1,tools:{write_file:'deny'}}}); await assert.rejects(initDenied.initializeInstruction('x'),/negada/);
 let checked=0; const replay=await createTools({root,permissionPolicy:{version:1,tools:{write_file:'deny'}},checkStop:async()=>{checked++;throw new Error('STOP')}}); await assert.rejects(replay.undo(),/STOP/); assert.equal(checked,1);
 await fs.rm(root,{recursive:true,force:true});
});

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-policy-matrix-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'sample.mjs'), 'export const value = 1;\n');
  await fs.writeFile(path.join(root, 'safe.test.mjs'), "import test from 'node:test'; test('mock', () => {});\n");
  return root;
}
test('ask nas sete inspeções funciona em plan/read-only sem liberar processos', async t => {
  const root = await fixture(t);
  const args = { list_files: {}, read_file: { path: 'sample.mjs' }, find_files: { pattern: '.mjs' }, search_text: { query: 'export' }, read_lines: { path: 'sample.mjs', start_line: 1, end_line: 1 }, preview_edit: { path: 'sample.mjs', old_text: '1', new_text: '2' }, project_info: {} };
  let confirmations = 0; const audits = [];
  const tools = await createTools({ root, readOnly: true, mode: 'plan', permissionPolicy: { version: 1, tools: { '*': 'ask' } }, controlApprove: async () => { confirmations++; return true; }, audit: async row => audits.push(row) });
  for (const [name, value] of Object.entries(args)) {
    const result = await tools.execute(name, value); assert.equal(result?.cancelled, undefined, name); assert.equal(result?.error, undefined, name);
    assert.equal(audits.at(-1).approval, 'manual', name);
  }
  assert.equal(confirmations, 7);
  await assert.rejects(tools.execute('run_command', { command: 'true' }), /somente leitura/);
  assert.equal(confirmations, 7);
});
test('ask nas cinco ações usa aprovação manual e não aprova outra ferramenta por engano', async t => {
  const root = await fixture(t); let manual = 0, automatic = 0; const audits = [];
  const tools = await createTools({ root, permissionPolicy: { version: 1, tools: { '*': 'ask' } }, approvalMode: 'automatic', approve: async () => { automatic++; return true; }, controlApprove: async () => { manual++; return true; }, audit: async row => audits.push(row) });
  await tools.execute('write_file', { path: 'edit.txt', content: 'before' });
  await tools.execute('replace_text', { path: 'edit.txt', old_text: 'before', new_text: 'after' });
  assert.equal((await tools.execute('run_command', { command: 'printf mock-command' })).code, 0);
  assert.equal((await tools.execute('check_syntax', { path: 'sample.mjs' })).status, 'sintaxe_valida');
  assert.equal((await tools.execute('run_tests', { paths: ['safe.test.mjs'] })).status, 'aprovado');
  assert.equal(manual, 5); assert.equal(automatic, 0); assert.ok(audits.every(row => row.approval === 'manual'));
  const specific = await createTools({ root, permissionPolicy: { version: 1, tools: { replace_text: 'ask' } }, approvalMode: 'automatic', approve: async () => { automatic++; return true; }, controlApprove: async () => { throw new Error('não deve pedir nesta ferramenta'); } });
  await specific.execute('write_file', { path: 'different.txt', content: 'separado' }); assert.equal(automatic, 1);
});
test('auditoria negada registra motivo e falha de auditoria interrompe sem ação', async t => {
  const root = await fixture(t); const records = [];
  const denied = await createTools({ root, permissionPolicy: { version: 1, tools: { write_file: 'deny' } }, audit: async row => records.push(row) });
  await assert.rejects(denied.execute('write_file', { path: 'bad', content: 'x' }), /negada/);
  assert.match(records[0].result.error, /negada/); assert.equal(records[0].approval, 'denied');
  const error = Object.assign(new Error('AUDIT FAILED'), { name: 'SafetyError' });
  const failing = await createTools({ root, permissionPolicy: { version: 1, tools: { '*': 'deny' } }, audit: async () => { throw error; } });
  await assert.rejects(failing.execute('write_file', { path: 'bad', content: 'x' }), e => e === error);
  await assert.rejects(fs.stat(path.join(root, 'bad')), { code: 'ENOENT' });
});
test('undo e redo são conservadoramente negados pela política de edição', async t => {
  const root = await fixture(t);
  const records = [];
  const tools = await createTools({ root, permissionPolicy: { version: 1, tools: { replace_text: 'deny' } }, approve: async () => true, controlApprove: async () => { throw new Error('não deve perguntar'); }, audit: async row => records.push(row) });
  await tools.execute('write_file', { path: 'new.txt', content: 'preservar' });
  await assert.rejects(tools.undo(), /negada/); await assert.rejects(tools.redo(), /negada/);
  assert.equal(await fs.readFile(path.join(root, 'new.txt'), 'utf8'), 'preservar');
  assert.equal(tools.historyStatus().undo, 1); assert.ok(records.slice(-2).every(row => row.approval === 'denied' && row.result.error));
});

test('política inválida não ecoa JSON privado e exemplo fornecido é válido', async () => {
  const marker = 'PRIVATE-POLICY-CONTENT';
  await assert.rejects(loadPermissionPolicy({ tools: { execute: async () => ({ content: `${marker}{` }) }, file: 'policy.json' }), error => !error.message.includes(marker) && /JSON de permissões inválido/.test(error.message));
  const example = JSON.parse(await fs.readFile(new URL('../examples/permissions-restricted.json', import.meta.url), 'utf8'));
  assert.equal(validatePermissionPolicy(example).tools.run_command, 'deny');
});
test('catálogo vazio omite tools e tool_choice da requisição, sem perder defesa em execute', async () => {
  const { completion } = await import('../src/agent.mjs');
  let payload;
  await completion({ baseUrl: 'https://example.invalid/v1', apiKey: 'fake', model: 'mock', messages: [], tools: [], fetchImpl: async (_url, request) => {
    payload = JSON.parse(request.body);
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'só texto' } }] }));
  } });
  assert.equal(Object.hasOwn(payload, 'tools'), false); assert.equal(Object.hasOwn(payload, 'tool_choice'), false);
});
