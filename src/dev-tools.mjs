import path from 'node:path';
import fs from 'node:fs/promises';
import { checkCss, checkHtml, formatWebCheck } from './web-check.mjs';

const MAX_PACKAGE = 128 * 1024;
const MAX_SOURCE = 128 * 1024;
const MAX_TESTS = 20;
const INDICATORS = ['README.md', 'tsconfig.json', 'jsconfig.json', 'pyproject.toml', 'requirements.txt', 'setup.py', 'setup.cfg', 'pytest.ini', 'tox.ini', 'Pipfile', 'poetry.lock', 'uv.lock', 'Cargo.toml', 'go.mod', 'Makefile', 'Dockerfile', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock', '.gitignore'];
const JS_SOURCE = /\.(?:js|mjs|cjs)$/i;
const JS_TEST = /\.test\.(?:js|mjs|cjs)$/i;
const PY_SOURCE = /\.py$/;
const CSS_SOURCE = /\.css$/i;
const HTML_SOURCE = /\.html?$/i;
const PY_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PY_TEST_FILE = /^(?:test_[A-Za-z0-9_]+|[A-Za-z0-9_]+_test)\.py$/;
const PYTHON = 'python3';
// Compila sem executar e sem gravar bytecode; imprime uma linha curta por erro.
const PY_CHECK = [
  'import sys',
  'try:',
  '    compile(open(sys.argv[1], "rb").read(), sys.argv[1], "exec", dont_inherit=True)',
  'except (SyntaxError, ValueError, RecursionError, MemoryError) as e:',
  '    print(f"{type(e).__name__}: {getattr(e, \'msg\', None) or e} (linha {getattr(e, \'lineno\', \'?\')}, coluna {getattr(e, \'offset\', \'?\')})")',
  '    sys.exit(1)',
].join('\n');

// Converte um caminho relativo de teste Python em nome de módulo para unittest.
// Cada componente precisa ser identificador ASCII; isso evita nomes que o
// unittest interpretaria como opção ou como padrão de busca.
export function pythonTestModule(relative) {
  if (typeof relative !== 'string' || !relative || relative.length > 400 || relative.includes('\0')) return null;
  const parts = relative.split('/');
  const file = parts.pop();
  if (!PY_TEST_FILE.test(file) || parts.some(p => !PY_IDENT.test(p))) return null;
  return [...parts, file.slice(0, -3)].join('.');
}
export const definitions = [
  { type: 'function', function: { name: 'project_info', description: 'Lê metadados do projeto e informa arquivos indicadores. Não executa scripts nem instala dependências.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
  { type: 'function', function: { name: 'check_syntax', description: 'Analisa a sintaxe de um arquivo JavaScript (Node.js --check), Python (compile do Python 3), CSS ou HTML (verificação estrutural: chaves, aspas, comentários e tags sem fechar), sem executá-lo e sem gravar bytecode. Requer aprovação local explícita.', parameters: { type: 'object', properties: { path: { type: 'string', description: 'Caminho relativo ao projeto para arquivo .js, .mjs, .cjs ou .py' } }, required: ['path'], additionalProperties: false } } },
  { type: 'function', function: { name: 'run_tests', description: 'Executa somente arquivos de teste nomeados explicitamente: JavaScript com node --test ou Python com python3 -m unittest. Não misture linguagens na mesma chamada. Executa código do projeto e requer aprovação explícita.', parameters: { type: 'object', properties: { paths: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string' }, description: 'Caminhos relativos ao projeto para .test.js, .test.mjs, .test.cjs, ou Python test_*.py / *_test.py (pastas e arquivos com nomes de identificador Python, usando / como separador)' } }, required: ['paths'], additionalProperties: false } } },
];
const critical = e => ['EmergencyStop', 'SafetyError', 'fatalEmergencyStop'].includes(e?.name);

export function createDevTools({ root, resolveSafe, read, write, readOnly = false, approve, runProcess, checkStop = async () => {}, confirm, decision } = {}) {
  if (!root || typeof resolveSafe !== 'function' || typeof read !== 'function' || typeof runProcess !== 'function') throw new TypeError('createDevTools requer root, resolveSafe, read e runProcess');
  const projectRoot = path.resolve(root); const inside = p => p === projectRoot || p.startsWith(projectRoot.endsWith(path.sep) ? projectRoot : projectRoot + path.sep);
  const safe = async input => { if (typeof input !== 'string' || !input || input.includes('\0')) throw new Error('Caminho relativo ao projeto inválido'); const absolute = await resolveSafe(input); if (typeof absolute !== 'string' || !path.isAbsolute(absolute)) throw new Error('O resolvedor de caminhos não retornou um caminho absoluto'); const resolved = path.resolve(absolute); if (!inside(resolved)) throw new Error('O caminho está fora da raiz do projeto'); return resolved; };
  const deniedReadonly = async () => typeof readOnly === 'function' ? Boolean(await readOnly()) : Boolean(readOnly);
  const ask = async (message, invocationDecision) => {
    if (typeof confirm === 'function') return confirm(message, invocationDecision);
    if (typeof approve !== 'function') { if (invocationDecision) invocationDecision.approval = 'denied'; return false; }
    if (invocationDecision) { await checkStop(); const ok = await approve(message) === true; invocationDecision.approval = ok ? 'manual' : 'denied'; await checkStop(); return ok; }
    return (await approve(message)) === true;
  };
  const readBytes = async absolute => { const result = await read(absolute); return Buffer.isBuffer(result) ? result : Buffer.from(typeof result === 'string' ? result : result?.content ?? ''); };
  const readText = async (absolute, limit) => { const buf = await readBytes(absolute); if (buf.length > limit) throw new Error(`O arquivo excede o limite de ${limit} bytes`); return new TextDecoder('utf-8', { fatal: true }).decode(buf); };
  const regularExists = async relative => { try { const p = await safe(relative); return (await fs.lstat(p)).isFile(); } catch (e) { if (critical(e)) throw e; return false; } };
  const capture = async relative => { const file = await safe(relative); const st = await fs.lstat(file); if (!st.isFile()) throw new Error(`${relative} não é arquivo regular (diretórios e links simbólicos não são permitidos)`); const bytes = await readBytes(file); if (bytes.length > MAX_SOURCE) throw new Error(`O arquivo excede o limite de ${MAX_SOURCE} bytes`); new TextDecoder('utf-8', { fatal: true }).decode(bytes); return { file, bytes }; };
  const stillApproved = async (relative, snapshot) => { const file = await safe(relative); const st = await fs.lstat(file); if (!st.isFile()) throw new Error(`${relative} deixou de ser um arquivo regular`); const bytes = await readBytes(file); return file === snapshot.file && bytes.equals(snapshot.bytes); };
  const processResult = result => { const out = { ok: result?.code === 0 && !result?.timedOut && !result?.error, output: result?.output ?? '', truncated: Boolean(result?.truncated) }; for (const k of ['code', 'signal', 'timedOut', 'error']) if (result && Object.hasOwn(result, k)) out[k] = result[k]; return out; };
  async function projectInfo() {
    let pkg;
    try { const p = await safe('package.json'); let text; try { text = await readText(p, MAX_PACKAGE); } catch (e) { if (e?.code === 'ENOENT') text = null; else throw e; }
      if (text !== null) { try { pkg = JSON.parse(text); } catch { return { error: 'package.json contém JSON inválido; não foi possível ler os metadados do projeto.' }; } if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return { error: 'package.json deve conter um objeto JSON.' }; }
    } catch (e) { if (critical(e)) throw e; if (e?.code !== 'ENOENT') return { error: `Não foi possível ler package.json: ${e.message}` }; }
    const scripts = Object.create(null); if (pkg?.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts)) for (const [k, v] of Object.entries(pkg.scripts).slice(0, 20)) scripts[String(k).slice(0, 200)] = String(v).slice(0, 500);
    const depCounts = {}; for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) depCounts[field] = pkg?.[field] && typeof pkg[field] === 'object' && !Array.isArray(pkg[field]) ? Object.keys(pkg[field]).length : 0;
    const indicators = []; for (const name of INDICATORS) if (await regularExists(name)) indicators.push(name);
    return { name: typeof pkg?.name === 'string' ? pkg.name.slice(0, 500) : null, type: typeof pkg?.type === 'string' ? pkg.type.slice(0, 500) : null, scripts, dependencyCounts: depCounts, indicatorFiles: indicators };
  }
  async function checkSyntax(args, d) {
    const isPy = typeof args?.path === 'string' && PY_SOURCE.test(args.path);
    const isCss = typeof args?.path === 'string' && CSS_SOURCE.test(args.path);
    const isHtml = typeof args?.path === 'string' && HTML_SOURCE.test(args.path);
    if (!args || typeof args.path !== 'string' || (!isPy && !isCss && !isHtml && !JS_SOURCE.test(args.path))) return { error: 'path deve indicar um arquivo .js, .mjs, .cjs, .py, .css, .html ou .htm.' };
    if (!(isCss || isHtml) && await deniedReadonly()) return { error: 'Bloqueado: o modo somente leitura impede a execução de processos (CSS/HTML são análise em memória e continuam permitidos).' };
    let snapshot; try { snapshot = await capture(args.path); } catch (e) { if (critical(e)) throw e; return { error: `Não foi possível ler o arquivo-fonte protegido: ${e.message}` }; }
    const tool = isCss || isHtml ? 'verificação estática interna de ' + (isCss ? 'CSS' : 'HTML') + ' (nenhum processo externo)' : isPy ? 'Python 3 (compile, sem gravar bytecode)' : 'Node.js --check';
    if (!((isCss || isHtml) && await deniedReadonly()) && !(await ask(`A análise de sintaxe usará ${tool} em ${snapshot.file}, na pasta raiz ${projectRoot}. Apenas analisa a sintaxe; não executa o código. Aprova?`, d))) return { error: 'A análise de sintaxe não foi aprovada.' };
    try { if (!(await stillApproved(args.path, snapshot))) return { error: 'Execução cancelada: o arquivo mudou após a aprovação.' }; } catch (e) { if (critical(e)) throw e; return { error: `Execução cancelada: não foi possível revalidar o arquivo após aprovação: ${e.message}` }; }
    await checkStop();
    if (isCss || isHtml) {
      // Análise em memória do arquivo já capturado e revalidado; não executa nem grava nada.
      let source;
      try { source = await readText(snapshot.file, MAX_SOURCE); } catch (e) { if (critical(e)) throw e; return { error: `Não foi possível ler o arquivo: ${e.message}` }; }
      const found = isCss ? checkCss(source) : checkHtml(source);
      return { ok: found.ok, status: found.ok ? 'estrutura_valida' : 'erro_de_estrutura', output: formatWebCheck(found), errors: found.errors.length, warnings: found.warnings.length, code: found.ok ? 0 : 1, note: `Verificação estrutural de ${isCss ? 'CSS' : 'HTML'}: não valida propriedades, compatibilidade nem aparência; abra a página para confirmar o resultado visual.` };
    }
    const raw = isPy
      ? await runProcess(PYTHON, ['-I', '-B', '-c', PY_CHECK, snapshot.file], { timeoutMs: 15000, maxOutput: 24000, cwd: projectRoot })
      : await runProcess(process.execPath, ['--check', snapshot.file], { timeoutMs: 15000, maxOutput: 24000, cwd: projectRoot });
    const result = processResult(raw);
    if (isPy && raw?.error && /ENOENT/.test(raw.error)) { result.status = 'python_indisponivel'; result.note = 'python3 não foi encontrado no PATH; nada foi verificado.'; return result; }
    result.status = raw?.timedOut ? 'timeout' : raw?.code === 0 && !raw?.error ? 'sintaxe_valida' : 'erro_de_sintaxe';
    result.note = `Esta verificação analisa somente a sintaxe ${isPy ? 'Python' : 'JavaScript'}; não valida tipos ou semântica.`; return result;
  }
  async function runTests(args, d) {
    const paths = args?.paths;
    const WRONG = 'paths deve conter de 1 a 20 caminhos explícitos para arquivos .test.js, .test.mjs, .test.cjs ou Python test_*.py / *_test.py (pastas e arquivos com nomes de identificador Python, separador /).';
    if (!Array.isArray(paths) || paths.length < 1 || paths.length > MAX_TESTS || paths.some(p => typeof p !== 'string')) return { error: WRONG };
    const jsCount = paths.filter(p => JS_TEST.test(p)).length;
    const modules = paths.map(p => (JS_TEST.test(p) ? null : pythonTestModule(p)));
    const pyCount = modules.filter(Boolean).length;
    if (jsCount + pyCount !== paths.length) return { error: WRONG };
    if (jsCount && pyCount) return { error: 'Não misture testes JavaScript e Python na mesma chamada; faça uma chamada por linguagem.' };
    const isPy = pyCount > 0;
    if (isPy && new Set(paths).size !== paths.length) return { error: 'paths não pode conter caminhos repetidos.' };
    if (await deniedReadonly()) return { error: 'Bloqueado: o modo somente leitura impede a execução de processos.' };
    const files = [], snapshots = []; try { for (const p of paths) { const snap = await capture(p); snapshots.push({ path: p, snapshot: snap }); files.push(snap.file); } } catch (e) { if (critical(e)) throw e; return { error: `Não foi possível ler o arquivo de teste protegido: ${e.message}` }; }
    const exactPaths = files.map(f => `- ${f}`).join('\n');
    const runner = isPy ? 'python3 -m unittest' : 'node --test';
    if (!(await ask(`ALTO RISCO: ${runner} executará código arbitrário, que não está isolado, nos seguintes arquivos nomeados. Raiz do projeto: ${projectRoot}\n${exactPaths}\nAprova a execução?`, d))) return { error: 'A execução dos testes não foi aprovada.' };
    try { for (const { path: p, snapshot } of snapshots) if (!(await stillApproved(p, snapshot))) return { error: `Execução cancelada: o arquivo ${snapshot.file} mudou após a aprovação.` }; } catch (e) { if (critical(e)) throw e; return { error: `Execução cancelada: não foi possível revalidar os arquivos após aprovação: ${e.message}` }; }
    await checkStop();
    const raw = isPy
      ? await runProcess(PYTHON, ['-B', '-m', 'unittest', '-v', ...modules], { timeoutMs: 60000, maxOutput: 24000, cwd: projectRoot })
      : await runProcess(process.execPath, ['--test', '--test-concurrency=1', ...files], { timeoutMs: 60000, maxOutput: 24000, cwd: projectRoot });
    const result = processResult(raw);
    if (isPy && raw?.error && /ENOENT/.test(raw.error)) { result.status = 'python_indisponivel'; result.note = 'python3 não foi encontrado no PATH; nenhum teste foi executado.'; return result; }
    // Python anterior a 3.12 sai com 0 mesmo sem executar nenhum teste; isso nunca conta como aprovado.
    if (isPy && result.ok && /^Ran 0 tests? in /m.test(raw.output ?? '')) { result.ok = false; result.note = 'Nenhum teste foi executado; confira nomes de classes e métodos (test*).'; }
    result.status = raw?.timedOut ? 'timeout' : result.ok ? 'aprovado' : 'falhou'; return result;
  }
  return { execute: async (name, args = {}, invocationDecision = decision) => {
    try { await checkStop(); if (name === 'project_info') return await projectInfo(); if (name === 'check_syntax') return await checkSyntax(args, invocationDecision); if (name === 'run_tests') return await runTests(args, invocationDecision); return { error: `Ferramenta de desenvolvimento desconhecida: ${String(name)}` }; }
    catch (e) { if (critical(e)) throw e; return { error: e?.message ?? String(e) }; }
  } };
}
