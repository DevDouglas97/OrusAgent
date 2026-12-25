import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { checkCss, checkHtml } from '../src/web-check.mjs';
import { createTools, definitions } from '../src/tools.mjs';
import { scanSource, createSkillStore, parseFrontmatter } from '../src/skills.mjs';
import { createQuotaMonitor } from '../src/quota.mjs';
import { createRequestSummary } from '../src/summary.mjs';
import { runTask, completeHistory, SYSTEM } from '../src/agent.mjs';
import { parsePatch } from '../src/patch.mjs';
const exec = promisify(execFile);
const cli = new URL('../bin/orus.mjs', import.meta.url).pathname;
const tmp = async t => { const d = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-r16-')); t.after(() => fs.rm(d, { recursive: true, force: true })); return d; };

test('CSS: aceita CSS válido e acusa chaves, aspas, comentário e ponto e vírgula', () => {
  assert.equal(checkCss('a{color:red;background:url(data:image/png;base64,AA==)}\n@media (max-width:600px){.x{margin:0 auto;font-family:"A;B",serif}}\n/* c */').ok, true);
  assert.match(checkCss('a{color:red}}').errors[0].message, /sobrando/);
  assert.match(checkCss('a{color:red;\nb{x:y}').errors[0].message, /nunca fechada/);
  assert.match(checkCss('a{content:"abc;\n}').errors[0].message, /aspas/);
  assert.match(checkCss('a{color:red} /* x').errors[0].message, /comentário/);
  const semi = checkCss('a{\n color:red\n background:blue;\n}');
  assert.equal(semi.ok, false); assert.equal(semi.errors[0].line, 3); assert.match(semi.errors[0].message, /antes de "background:"/);
});

test('HTML: aceita HTML válido e acusa tags, aspas, comentário e CSS em <style>', () => {
  assert.equal(checkHtml('<!doctype html><html><head><title>x</title><style>a{color:red}</style></head><body><p>a < b<br><ul><li>1<li>2</ul><img src="a.png"></body></html>').ok, true);
  const bad = checkHtml('<!doctype html><div id="a"><span>x</div><div id="a"></div>');
  assert.equal(bad.ok, false); assert.match(bad.errors[0].message, /<span>.*não foi fechada/); assert.match(bad.warnings[0].message, /id "a" repetido/);
  assert.match(checkHtml('<div class="a>x</div>').errors[0].message, /aspas/);
  assert.match(checkHtml('<p>x</p></div>').errors[0].message, /sem abertura/);
  assert.match(checkHtml('<!-- aberto <p>x</p>').errors[0].message, /comentário/);
  assert.match(checkHtml('<!doctype html><style>a{color:red</style>').errors[0].message, /CSS em <style>/);
});

test('check_syntax verifica .css e .html com aprovação e sem processo externo', async t => {
  const root = await tmp(t);
  await fs.writeFile(path.join(root, 'a.css'), 'a{color:red;'); await fs.writeFile(path.join(root, 'b.html'), '<!doctype html><p>ok</p>');
  let asked = 0;
  const tools = await createTools({ root, approve: async () => { asked++; return true; } });
  const bad = await tools.execute('check_syntax', { path: 'a.css' });
  assert.equal(bad.ok, false); assert.equal(bad.status, 'erro_de_estrutura'); assert.match(bad.output, /linha 1: erro/);
  const good = await tools.execute('check_syntax', { path: 'b.html' });
  assert.equal(good.ok, true); assert.equal(good.code, 0); assert.equal(asked, 2);
  const denied = await (await createTools({ root })).execute('check_syntax', { path: 'a.css' });
  assert.match(denied.error, /não foi aprovada/);
  assert.match((await tools.execute('check_syntax', { path: 'x.txt' })).error, /\.css, \.html/);
});

async function skillTree(root) {
  await fs.mkdir(path.join(root, 'skills/revisar'), { recursive: true });
  await fs.writeFile(path.join(root, 'skills/revisar/SKILL.md'), '---\nname: revisar\ndescription: Revisa código com checklist curto\n---\n# Passos\n1. Leia\n2. Aponte riscos\n');
  await fs.mkdir(path.join(root, 'skills/ruim'), { recursive: true });
  await fs.writeFile(path.join(root, 'skills/ruim/SKILL.md'), '---\nname: outro\ndescription: nome diferente da pasta\n---\nx');
  await fs.mkdir(path.join(root, 'skills/semdesc'), { recursive: true });
  await fs.writeFile(path.join(root, 'skills/semdesc/SKILL.md'), '---\nname: semdesc\n---\nx');
  await fs.mkdir(path.join(root, 'comandos'), { recursive: true });
  await fs.writeFile(path.join(root, 'comandos/resumir.md'), '---\ndescription: Resume um arquivo\n---\nResuma o arquivo: $ARGUMENTS');
  await fs.writeFile(path.join(root, 'comandos/help.md'), 'reservado');
}

test('skills: só nome/descrição no catálogo, conteúdo sob demanda, inválidas viram avisos', async t => {
  const root = await tmp(t); await skillTree(root);
  const scan = await scanSource({ skillsDir: path.join(root, 'skills'), commandsDir: path.join(root, 'comandos'), source: 'projeto' });
  assert.deepEqual(scan.skills.map(s => s.name), ['revisar']);
  assert.equal(scan.warnings.filter(w => /ignorad/.test(w)).length, 3);
  const store = createSkillStore([scan]);
  assert.match(store.catalog(), /revisar \(projeto\): Revisa código com checklist curto/);
  assert.ok(!store.catalog().includes('Aponte riscos'));
  assert.match(store.load('revisar').content, /Aponte riscos/); assert.match(store.load('revisar').note, /não autoriza/);
  assert.throws(() => store.load('../etc/passwd'), /Skill desconhecida/);
  assert.equal(store.expand('resumir', 'a.js'), 'Resuma o arquivo: a.js');
  assert.deepEqual(parseFrontmatter('sem cabeçalho').meta, {});
});

test('skills: pessoal vence projeto; links simbólicos e arquivos grandes são ignorados', async t => {
  const root = await tmp(t); await skillTree(root);
  const other = await tmp(t); await fs.mkdir(path.join(other, 'skills/revisar'), { recursive: true });
  await fs.writeFile(path.join(other, 'skills/revisar/SKILL.md'), '---\nname: revisar\ndescription: pessoal\n---\nPESSOAL');
  await fs.mkdir(path.join(other, 'skills/grande'), { recursive: true });
  await fs.writeFile(path.join(other, 'skills/grande/SKILL.md'), '---\nname: grande\ndescription: x\n---\n' + 'a'.repeat(40000));
  await fs.symlink(path.join(root, 'skills/revisar'), path.join(other, 'skills/link'));
  const personal = await scanSource({ skillsDir: path.join(other, 'skills'), commandsDir: path.join(other, 'comandos'), source: 'pessoal' });
  assert.deepEqual(personal.skills.map(s => s.name), ['revisar']);
  assert.ok(personal.warnings.some(w => /grande/.test(w)));
  const project = await scanSource({ skillsDir: path.join(root, 'skills'), commandsDir: path.join(root, 'comandos'), source: 'projeto' });
  const store = createSkillStore([personal, project]);
  assert.match(store.load('revisar').content, /PESSOAL/);
  assert.ok(store.warnings.some(w => /já existe uma de pessoal/.test(w)));
});

test('load_skill só existe com skills, funciona em somente leitura e não muda a contagem padrão', async t => {
  const root = await tmp(t);
  assert.equal((await createTools({ root })).definitions.length, 15); assert.equal((await createTools({ root, readOnly: true })).definitions.length, 9);
  await skillTree(root);
  const scan = await scanSource({ skillsDir: path.join(root, 'skills'), commandsDir: path.join(root, 'comandos'), source: 'projeto' });
  const skills = createSkillStore([scan]);
  const tools = await createTools({ root, readOnly: true, skills });
  assert.equal(tools.definitions.length, 10); // 9 somente leitura + load_skill
  assert.match((await tools.execute('load_skill', { name: 'revisar' })).content, /Passos/);
  await assert.rejects(tools.execute('load_skill', { name: 'nada' }), /desconhecida/);
  assert.equal(definitions.length, 15);
});

test('cota: avisa uma vez ao chegar a 80% e zera quando a janela esvazia', () => {
  let now = 0; const q = createQuotaMonitor({ limit: 10, now: () => now });
  const warns = []; for (let i = 0; i < 12; i++) { now += 1000; warns.push(q.record().warn); }
  assert.equal(warns.filter(Boolean).length, 1); assert.equal(warns.indexOf(true), 7);
  assert.equal(q.record().over, true);
  now += 120000; assert.equal(q.count(), 0);
  assert.equal(q.record().near, false);
  assert.throws(() => createQuotaMonitor({ limit: 0 }));
});

test('resumo por pedido agrupa leituras, prévias, escritas e provedores', () => {
  let now = 0; const s = createRequestSummary({ now: () => now });
  s.api({ usage: { total_tokens: 10 }, provider: 'um' }); s.api({ provider: 'dois' });
  for (const n of ['read_file', 'read_lines', 'search_text', 'preview_patch', 'apply_patch']) s.tool(n);
  s.switched(); now = 5400;
  assert.equal(s.text(), 'Resumo do pedido: 2 requisição(ões) à API, 3 leituras, 1 prévias, 1 escritas, 10 tokens, 1 troca(s) de provedor; 5 s; provedores: um×1, dois×1.');
});

test('retomada: erro entrega histórico parcial consistente (sem rodada de ferramentas incompleta)', async t => {
  const root = await tmp(t); await fs.writeFile(path.join(root, 'a.txt'), 'x');
  const tools = await createTools({ root });
  const replies = [
    { message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }] } },
    { message: { role: 'assistant', content: null, tool_calls: [{ id: 'c2', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }] } },
  ];
  let n = 0;
  const request = async () => { if (n < 2) return replies[n++]; throw Object.assign(new Error('HTTP 429'), { httpStatus: 429 }); };
  await assert.rejects(runTask({ prompt: 'leia', tools, request, onText() {} }), e => {
    assert.equal(e.messages[0].role, 'user'); assert.equal(e.messages.at(-1).role, 'tool');
    assert.deepEqual(e.messages.map(m => m.role), ['user', 'assistant', 'tool', 'assistant', 'tool']);
    return true;
  });
  const incomplete = [{ role: 'user', content: 'x' }, { role: 'assistant', content: null, tool_calls: [{ id: 'a' }, { id: 'b' }] }, { role: 'tool', tool_call_id: 'a', content: '1' }];
  assert.deepEqual(completeHistory(incomplete), [{ role: 'user', content: 'x' }]);
  assert.equal(completeHistory([{ role: 'user', content: 'x' }]).length, 1);
});

test('prompt orienta replace_text para mudanças pequenas; erro de patch mostra linha e formato', () => {
  assert.match(SYSTEM, /prefira replace_text com old_text copiado literalmente/);
  assert.match(SYSTEM, /reserve preview_patch\/apply_patch para mudanças grandes/);
  assert.match(SYSTEM, /\.css e \.html/);
  assert.throws(() => parsePatch('*** Begin Patch\n*** Update File: a.txt\n@@\n-x\n+y\nsem prefixo\n*** End Patch\n'), /linha 6 do patch, dentro de a\.txt.*"\+", "-" ou espaço.*replace_text/s);
  assert.throws(() => parsePatch('*** Begin Patch\n*** Add File: n.txt\n+a\nb\n*** End Patch\n'), /linha 4 do patch, arquivo n\.txt/);
});

test('CLI: skills do projeto são ignoradas sem confirmação interativa; sem skills não há load_skill', async t => {
  const root = await tmp(t); await skillTree(root);
  const tools = []; 
  const server = http.createServer(async (req, res) => { let b = ''; for await (const c of req) b += c; const body = JSON.parse(b); tools.push((body.tools ?? []).map(x => x.function.name)); tools.push(body.messages[0].content); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] })); });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => new Promise(r => server.close(r)));
  const env = { ...process.env, HOME: await tmp(t), ORUS_API_KEY: 'k', ORUS_MODEL: 'm', ORUS_BASE_URL: `http://127.0.0.1:${server.address().port}/v1` };
  const { stdout } = await exec(process.execPath, [cli, '--project', root, 'oi'], { env });
  assert.match(stdout, /Skills\/comandos do projeto IGNORADOS/);
  assert.ok(!tools[0].includes('load_skill')); assert.ok(!tools[1].includes('Skills disponíveis'));
  // Skill pessoal entra no catálogo e habilita load_skill.
  await fs.mkdir(path.join(env.HOME, '.orus/skills/dica'), { recursive: true });
  await fs.writeFile(path.join(env.HOME, '.orus/skills/dica/SKILL.md'), '---\nname: dica\ndescription: Dica pessoal\n---\ncorpo');
  tools.length = 0;
  await exec(process.execPath, [cli, '--project', root, 'oi'], { env });
  assert.ok(tools[0].includes('load_skill')); assert.match(tools[1], /- dica \(pessoal\): Dica pessoal/); assert.ok(!tools[1].includes('corpo'));
  tools.length = 0;
  await exec(process.execPath, [cli, '--project', root, '--no-skills', 'oi'], { env });
  assert.ok(!tools[0].includes('load_skill'));
});
