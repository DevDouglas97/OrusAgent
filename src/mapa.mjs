import fs from 'node:fs/promises';
import path from 'node:path';
import { warningsFor } from './verify.mjs';

// Mapa do projeto sem gastar token (0.2.21): varredura determinística e
// offline, com os mesmos tetos e bloqueios das ferramentas de leitura.
// Nada é enviado à API; segredo literal aparece só como arquivo/linha.
const MAX_ENTRIES = 2000, MAX_DEPTH = 12, MAX_FILE = 128 * 1024, MAX_BYTES = 4 * 1024 * 1024;
const SKIP_DIRS = new Set(['.git', '.orus', 'node_modules', 'build', 'dist', 'coverage', 'vendor', '.cache', '.venv', 'venv', '__pycache__', 'target', '.next', '.terraform']);
const BLOCKED = /^(?:\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.docker|\.env(?:\..*)?|\.envrc|\.npmrc|\.pypirc|\.netrc|\.git-credentials|\.htpasswd|credentials(?:\..*)?|secrets(?:\..*)?|auth\.json|terraform\.tfstate(?:\..*)?|id_(?:rsa|dsa|ed25519|ecdsa)(?:\.pub)?)$/i;
const SECRET_EXT = /\.(?:pem|key|p12|pfx|keystore|kdbx|ovpn|tfvars)$/i;
const LANG = { '.js': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript', '.ts': 'TypeScript', '.py': 'Python', '.css': 'CSS', '.html': 'HTML', '.htm': 'HTML', '.json': 'JSON', '.md': 'Markdown', '.sh': 'Shell', '.yml': 'YAML', '.yaml': 'YAML', '.toml': 'TOML', '.sql': 'SQL', '.go': 'Go', '.rs': 'Rust', '.java': 'Java', '.php': 'PHP', '.rb': 'Ruby' };
const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.py', '.go', '.rs', '.java', '.php', '.rb', '.sh']);
const ENTRY_NAMES = new Set(['index.js', 'index.mjs', 'main.js', 'main.mjs', 'server.js', 'app.js', 'cli.js', 'main.py', 'app.py', 'manage.py', '__main__.py', 'main.go', 'main.rs']);

export async function buildProjectMap(root) {
  const absRoot = await fs.realpath(root);
  const files = [];
  let visited = 0, truncated = false;
  const stack = [{ abs: absRoot, depth: 0 }];
  while (stack.length) {
    const current = stack.pop();
    let dir;
    try { dir = await fs.opendir(current.abs); } catch { continue; }
    for await (const ent of dir) {
      if (visited >= MAX_ENTRIES) { truncated = true; break; }
      visited++;
      if (SKIP_DIRS.has(ent.name.toLowerCase()) || BLOCKED.test(ent.name) || SECRET_EXT.test(ent.name)) continue;
      const abs = path.join(current.abs, ent.name);
      let st;
      try { st = await fs.lstat(abs); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { if (current.depth < MAX_DEPTH) stack.push({ abs, depth: current.depth + 1 }); else truncated = true; continue; }
      if (st.isFile()) files.push({ rel: path.relative(absRoot, abs).split(path.sep).join('/'), abs, size: st.size, ext: path.extname(ent.name).toLowerCase() });
    }
    if (truncated) break;
  }
  files.sort((a, b) => a.rel.localeCompare(b.rel));

  let pkg = null;
  const pkgFile = files.find(f => f.rel === 'package.json');
  if (pkgFile && pkgFile.size <= MAX_FILE) { try { pkg = JSON.parse(await fs.readFile(pkgFile.abs, 'utf8')); } catch { pkg = null; } }
  const declared = new Set();
  if (pkg) for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    if (pkg[field] && typeof pkg[field] === 'object') for (const name of Object.keys(pkg[field])) declared.add(name);
  }

  const byLang = new Map(), alerts = [], todos = [], entryPoints = [];
  let bytesRead = 0;
  for (const file of files) {
    const lang = LANG[file.ext] ?? 'outros';
    const entry = byLang.get(lang) ?? { count: 0, bytes: 0 };
    entry.count++; entry.bytes += file.size; byLang.set(lang, entry);
    if (ENTRY_NAMES.has(path.basename(file.rel)) || pkg?.main?.replace(/^\.\//, '') === file.rel || (pkg?.bin && Object.values(pkg.bin).map(v => String(v).replace(/^\.\//, '')).includes(file.rel))) entryPoints.push(file.rel);
    if (!CODE_EXT.has(file.ext) || file.size === 0 || file.size > MAX_FILE || bytesRead + file.size > MAX_BYTES) continue;
    bytesRead += file.size;
    let content;
    try { content = await fs.readFile(file.abs, 'utf8'); } catch { continue; }
    if (content.includes('\0')) continue;
    alerts.push(...warningsFor(content, { path: file.rel, pkg }));
    content.split(/\r?\n/).forEach((line, i) => {
      if (/\b(TODO|FIXME|XXX|HACK)\b/.test(line) && todos.length < 50) todos.push({ path: file.rel, line: i + 1, kind: line.match(/\b(TODO|FIXME|XXX|HACK)\b/)[1] });
    });
  }

  const testFiles = files.filter(f => /(?:\.test\.|\.spec\.|^test_|_test\.|\/tests?\/)/.test(f.rel));
  const testStems = new Set(testFiles.map(f => path.basename(f.rel).replace(/\.(?:test|spec)\./, '.').replace(/^test_/, '').replace(/_test(\.[^.]+)$/, '$1')));
  const untested = files.filter(f => CODE_EXT.has(f.ext) && !testFiles.includes(f) && !ENTRY_NAMES.has(path.basename(f.rel)) && !testStems.has(path.basename(f.rel))).map(f => f.rel).slice(0, 30);
  const largest = [...files].sort((a, b) => b.size - a.size).slice(0, 10);
  const missing = alerts.filter(a => a.type === 'missing-dependency');
  const native = alerts.filter(a => a.type === 'native-package');
  const secrets = alerts.filter(a => a.type === 'hardcoded-secret');

  const lines = [
    '# Mapa do projeto (Orus, offline — nenhum token gasto)',
    '',
    `Arquivos varridos: ${files.length}${truncated ? ' (varredura truncada pelos limites de segurança)' : ''}. Limites: ${MAX_ENTRIES} entradas, profundidade ${MAX_DEPTH}, leitura de até ${MAX_FILE / 1024} KiB por arquivo e ${MAX_BYTES / 1024 / 1024} MiB no total. Pastas sensíveis, symlinks e node_modules foram pulados.`,
    '',
    '## Estrutura por linguagem',
    ...[...byLang.entries()].sort((a, b) => b[1].count - a[1].count).map(([lang, e]) => `- ${lang}: ${e.count} arquivo(s), ${Math.round(e.bytes / 1024)} KiB`),
    '',
    '## Pontos de entrada prováveis',
    ...(entryPoints.length ? entryPoints.map(p => `- ${p}`) : ['- nenhum óbvio (index/main/server/app/cli ou main/bin do package.json)']),
    '',
    '## Maiores arquivos',
    ...largest.map(f => `- ${f.rel} (${Math.round(f.size / 1024)} KiB)`),
    '',
    '## Dependências',
    pkg ? `- Declaradas no package.json: ${declared.size ? [...declared].sort().join(', ') : 'nenhuma'}` : '- Sem package.json legível na raiz.',
    ...(missing.length ? missing.map(a => `- ⚠ import sem dependência declarada: ${a.path} usa "${a.specifier}"`) : ['- Nenhum import sem dependência declarada encontrado.']),
    ...(native.length ? native.map(a => `- ⚠ pacote nativo (risco no Zino-HD): ${a.path} usa "${a.package}"`) : []),
    '',
    '## Código sem teste correspondente provável',
    ...(untested.length ? untested.map(p => `- ${p}`) : ['- nenhum (ou todos têm teste com nome correspondente)']),
    '',
    '## TODO/FIXME',
    ...(todos.length ? todos.map(t => `- ${t.kind} em ${t.path}:${t.line}`) : ['- nenhum encontrado']),
    '',
    '## Alertas de segredo literal (só arquivo/linha, nunca o valor)',
    ...(secrets.length ? secrets.map(a => `- ${a.path}:${a.line} (${a.kind}) — prefira variável de ambiente`) : ['- nenhum encontrado']),
    '',
    '## Por onde começar a ler',
    ...(entryPoints.length ? entryPoints.slice(0, 3).map((p, i) => `${i + 1}. ${p}`) : ['1. README.md, se existir; depois o maior arquivo de código.']),
    ...(files.some(f => f.rel === 'README.md') ? ['- README.md da raiz para o contexto geral.'] : []),
    '',
  ];
  return { markdown: lines.join('\n'), files: files.length, truncated, alerts, todos, entryPoints, untested };
}
