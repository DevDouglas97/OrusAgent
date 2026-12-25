import { builtinModules } from 'node:module';

// Verificação determinística do host (0.2.17): imports × package.json,
// pacotes nativos arriscados no Zino-HD e segredos literais no código.
// Nada aqui executa código do projeto nem devolve o valor de um segredo.

const BUILTINS = new Set(builtinModules.flatMap(name => [name, name.replace(/^node:/, '')]));

// Pacotes que compilam código nativo na instalação (risco sem AVX / CPU fraca)
// e a alternativa em JavaScript puro quando existe.
export const NATIVE_PACKAGES = new Map([
  ['bcrypt', 'bcryptjs'],
  ['sqlite3', 'node:sqlite (Node 22+) ou sql.js'],
  ['better-sqlite3', 'node:sqlite (Node 22+)'],
  ['sharp', null],
  ['canvas', null],
  ['puppeteer', null],
  ['playwright', null],
  ['node-sass', 'sass (Dart Sass em JS)'],
  ['argon2', null],
  ['cpu-features', null],
  ['ssh2', null],
  ['leveldown', null],
  ['rocksdb', null],
  ['grpc', '@grpc/grpc-js'],
  ['fsevents', null],
  ['esbuild', null],
  ['rollup', null],
  ['swc', '@swc/core pode baixar binário; prefira ferramenta JS puro'],
]);

const JS_FILE = /\.(?:js|mjs|cjs)$/i;
const CODE_FILE = /\.(?:js|mjs|cjs|py)$/i;

export function extractImports(content) {
  if (typeof content !== 'string') return [];
  const found = [];
  const seen = new Set();
  const patterns = [
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\bimport\s+(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bexport\s+[^'";]*?\s+from\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of content.matchAll(pattern)) {
      const specifier = match[1].trim();
      if (specifier && !seen.has(specifier)) { seen.add(specifier); found.push(specifier); }
    }
  }
  return found;
}

export function packageNameOf(specifier) {
  if (!specifier || specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('#')) return null;
  if (specifier.startsWith('node:')) return null;
  const parts = specifier.split('/');
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  if (!name || BUILTINS.has(name) || BUILTINS.has(specifier)) return null;
  return name;
}

function declaredDependencies(pkg) {
  const names = new Set();
  if (!pkg || typeof pkg !== 'object') return names;
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const deps = pkg[field];
    if (deps && typeof deps === 'object' && !Array.isArray(deps)) for (const name of Object.keys(deps)) names.add(name);
  }
  return names;
}

export function checkImports(content, pkg) {
  const declared = declaredDependencies(pkg);
  const alerts = [];
  for (const specifier of extractImports(content)) {
    const name = packageNameOf(specifier);
    if (!name) continue;
    if (NATIVE_PACKAGES.has(name)) {
      const alternative = NATIVE_PACKAGES.get(name);
      alerts.push({
        type: 'native-package', package: name, specifier,
        message: `Pacote nativo "${name}": compila/baixa binário na instalação, risco no Zino-HD (CPU sem AVX, 5 GB de RAM)${alternative ? `; prefira ${alternative}` : '; considere alternativa em JavaScript puro'}.`,
      });
    }
    if (!declared.has(name)) {
      alerts.push({
        type: 'missing-dependency', package: name, specifier,
        message: pkg
          ? `Import "${specifier}" sem dependência "${name}" no package.json: o programa quebra ao iniciar. Declare a dependência ou remova o import.`
          : `Import "${specifier}" mas o projeto não tem package.json legível: não dá para confirmar a dependência "${name}".`,
      });
    }
  }
  return alerts;
}

const SECRET_ASSIGNMENT = /\b(password|passwd|senha|secret|api[_-]?key|access[_-]?token|auth[_-]?token|private[_-]?key)\b\s*[:=]\s*(['"`])((?:(?!\2).){3,})\2/i;
const PLACEHOLDER = /^(?:x+|\*+|changeme|change-me|example|exemplo|placeholder|your[-_ ]|sua[-_ ]|todo|none|null|undefined|\$\{|<)/i;

export function scanSecrets(content) {
  if (typeof content !== 'string') return [];
  const alerts = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/process\.env|os\.environ|getenv/.test(line)) continue;
    const match = line.match(SECRET_ASSIGNMENT);
    if (!match) continue;
    if (PLACEHOLDER.test(match[3].trim())) continue;
    // Nunca incluir o valor: só tipo e linha.
    alerts.push({
      type: 'hardcoded-secret', line: i + 1, kind: match[1].toLowerCase(),
      message: `Possível segredo literal (${match[1].toLowerCase()}) na linha ${i + 1}: não grave senha/chave no código; use variável de ambiente. O valor não é exibido aqui nem vai para o log.`,
    });
    if (alerts.length >= 10) break;
  }
  return alerts;
}

export function warningsFor(content, { path = '', pkg = null } = {}) {
  if (typeof content !== 'string') return [];
  const alerts = [];
  if (JS_FILE.test(path)) alerts.push(...checkImports(content, pkg));
  if (CODE_FILE.test(path)) alerts.push(...scanSecrets(content));
  return alerts.map(alert => ({ path, ...alert }));
}

export function formatWarnings(alerts) {
  if (!alerts?.length) return '';
  return `\nALERTAS DO HOST (verificação determinística, sem executar o código):\n${alerts.map(a => `- ${a.path ? `${a.path}: ` : ''}${a.message}`).join('\n')}`;
}

export const isJavaScriptFile = path => typeof path === 'string' && JS_FILE.test(path);
