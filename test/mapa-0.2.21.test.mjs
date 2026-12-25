import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildProjectMap } from '../src/mapa.mjs';

const run = promisify(execFile);

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-mapa-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'loja', main: 'server.js', dependencies: { express: '4' } }));
  await fs.writeFile(path.join(root, 'server.js'), "const express = require('express');\nconst bcrypt = require('bcrypt');\nconst password = 'admin123';\n// TODO: trocar senha padrão\n");
  await fs.mkdir(path.join(root, 'src'));
  await fs.writeFile(path.join(root, 'src', 'estoque.js'), 'export const estoque = [];\n');
  await fs.writeFile(path.join(root, 'src', 'estoque.test.js'), 'import test from "node:test";\n');
  await fs.writeFile(path.join(root, 'src', 'vendas.js'), 'export const vendas = [];\n');
  await fs.writeFile(path.join(root, '.env'), 'CHAVE=nao-pode-aparecer\n');
  await fs.mkdir(path.join(root, 'node_modules', 'x'), { recursive: true });
  await fs.writeFile(path.join(root, 'node_modules', 'x', 'index.js'), 'module.exports = 1;\n');
  return root;
}

test('mapa encontra entrada, dependência faltante, nativo, TODO, segredo sem valor e sem teste', async t => {
  const root = await fixture(t);
  const map = await buildProjectMap(root);
  assert.match(map.markdown, /server\.js/);
  assert.match(map.markdown, /import sem dependência declarada: server\.js usa "bcrypt"/);
  assert.match(map.markdown, /pacote nativo.*bcrypt/);
  assert.match(map.markdown, /TODO em server\.js:4/);
  assert.match(map.markdown, /server\.js:3 \(password\)/);
  assert.ok(!map.markdown.includes('admin123'));
  assert.ok(!map.markdown.includes('nao-pode-aparecer'));
  assert.ok(map.untested.includes('src/vendas.js'));
  assert.ok(!map.untested.includes('src/estoque.js'));
  assert.match(map.markdown, /Por onde começar/);
});

test('--mapa não exige chave de API e --mapa-salvar grava ORUS-MAPA.md', async t => {
  const root = await fixture(t);
  const bin = new URL('../bin/orus.mjs', import.meta.url).pathname;
  const env = { ...process.env };
  delete env.ORUS_API_KEY; delete env.OPENAI_API_KEY; delete env.ORUS_MODEL; delete env.OPENAI_MODEL;
  const { stdout } = await run(process.execPath, [bin, '--project', root, '--mapa'], { env });
  assert.match(stdout, /Mapa do projeto/);
  await assert.rejects(fs.stat(path.join(root, 'ORUS-MAPA.md')));
  const saved = await run(process.execPath, [bin, '--project', root, '--mapa-salvar'], { env });
  assert.match(saved.stdout, /Mapa salvo em ORUS-MAPA\.md/);
  assert.match(await fs.readFile(path.join(root, 'ORUS-MAPA.md'), 'utf8'), /Mapa do projeto/);
  await assert.rejects(run(process.execPath, [bin, '--project', root, '--read-only', '--mapa-salvar'], { env }), /não grava/);
});
