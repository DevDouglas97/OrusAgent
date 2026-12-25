import readline from 'node:readline';
import { Writable } from 'node:stream';
import { EYE_HEIGHT, EYE_WIDTH, eyeRow, eyeStateFromStatus, miniEye, normalizeEyeState } from './eye.mjs';

const ESC = '\x1b';
const MAX_HISTORY = 96_000;
const MAX_LINES = 16_000;
const RESET = `${ESC}[0m`;
const HIDE = `${ESC}[?25l`;
const SHOW = `${ESC}[?25h`;
const ALT_ON = `${ESC}[?1049h`;
const ALT_OFF = `${ESC}[?1049l`;

function safe(value, sanitizer) {
  let text;
  try { text = sanitizer(String(value ?? '')); }
  catch { text = '[conteúdo omitido: falha ao sanitizar]'; }
  if (typeof text !== 'string') text = String(text ?? '');
  text = text.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|.)/g, '')
    .replace(/[\x9b][0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x9d[^\x07]*(?:\x07|\x9c)/g, '');
  return text.replace(/[\x00-\x08\x09\x0B-\x1F\x7F-\x9F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, c => c === '\t' ? '    ' : '')
    .replace(/\r\n?/g, '\n');
}
function width(stream) { return Math.max(1, Number.isFinite(stream.columns) ? stream.columns : 80); }
function cw(c) {
  if (/\p{Mark}/u.test(c)) return 0;
  return /[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}]/u.test(c) ? 2 : 1;
}
function clip(s, cols) {
  let out = '', n = 0;
  for (const c of s) { const w = cw(c); if (n + w > cols) break; out += c; n += w; }
  return out;
}
function fit(s, cols) {
  const text = clip(s, cols);
  const cells = [...text].reduce((sum, c) => sum + cw(c), 0);
  return text + ' '.repeat(Math.max(0, cols - cells));
}
function lineWrap(lines, w) {
  const out = [];
  for (const line of lines) {
    let s = '', n = 0;
    for (const c of line) { const cw0 = cw(c); if (n + cw0 > w && s) { out.push(s); s = ''; n = 0; } s += c; n += cw0; }
    out.push(s);
  }
  return out;
}
// Cor de linha de diff na prévia (0.2.20). plain/NO_COLOR devolve o texto puro.
export function diffLineColor(line, plain = false) {
  if (plain || typeof line !== 'string') return null;
  if (/^\+/.test(line) && !/^\+\+\+/.test(line)) return '38;5;114;48;5;22';
  if (/^-/.test(line) && !/^---/.test(line)) return '38;5;210;48;5;52';
  if (/^@@/.test(line)) return '38;5;81;48;5;16';
  return null;
}

export function canUseTui({ input, output, env = process.env } = {}) {
  return Boolean(input?.isTTY && output?.isTTY && String(env.TERM ?? '').toLowerCase() !== 'dumb' && !env.NO_COLOR);
}

export const EYE_MIN_COLS = 64;
export const EYE_MIN_ROWS = 14;
const EYE_TICK_MS = 350;

export function createTui({ input = process.stdin, output = process.stdout, version = '0.2.12', project = '', model = '', mode = '', toolCount = 15, sanitize = value => value, onInterrupt = (code = 130) => process.exit(code), env = process.env, animate, eye } = {}) {
  const history = [];
  // O olho é opcional: ORUS_NO_EYE=1 o remove; ORUS_NO_ANIMATION=1 mantém o desenho parado.
  const eyeEnabled = eye ?? !/^(?:1|true)$/i.test(String(env?.ORUS_NO_EYE ?? ''));
  const animated = animate ?? !/^(?:1|true)$/i.test(String(env?.ORUS_NO_ANIMATION ?? ''));
  let rl, started = false, closed = false, status = '', scroll = 0, pendingQuestion;
  let eyeState = 'idle', eyeTick = 0, eyeTimer, eyeLayout = null;
  let resizeHandler, sigintHandler, inputEndHandler, keypressHandler;
  const processSignalHandlers = new Map();
  let plain = false, streaming = false;
  const clean = value => safe(value, sanitize);
  const color = (code, text) => plain ? text : `${ESC}[${code}m${text}${RESET}`;
  const footerText = 'Enter enviar  Ctrl+C sair  PgUp/PgDn historico';
  function terminalSize() { return { cols: width(output), rows: Math.max(1, Number.isFinite(output.rows) ? output.rows : 24) }; }
  function frame() {
    const { cols, rows } = terminalSize();
    const narrow = rows < 12;
    const headRows = narrow ? Math.min(2, rows) : Math.min(6, rows);
    const questionActive = Boolean(pendingQuestion);
    const fixedBottom = Math.min(rows, questionActive ? 3 : 2);
    const bodyHeight = Math.max(1, rows - headRows - fixedBottom);
    // O olho ocupa as 5 primeiras linhas do cabeçalho, à direita; a linha de traços fica inteira.
    const showEye = eyeEnabled && !narrow && cols >= EYE_MIN_COLS && rows >= EYE_MIN_ROWS;
    const leftW = showEye ? cols - EYE_WIDTH - 2 : cols;
    eyeLayout = showEye ? { col: cols - EYE_WIDTH + 1 } : null;
    const withEye = (text, y) => (showEye && y < EYE_HEIGHT ? `${text}${color('48;5;16', '  ')}${eyeRow(eyeState, eyeTick, y)}` : text);
    const heading = clip(clean(`ORUS ${version} / AGENTE DE PROGRAMACAO`), leftW);
    const oneLine = value => clean(value).replace(/\n/g, ' ');
    const details = [oneLine(`Projeto: ${project}`), oneLine(`Modelo: ${model}`), oneLine(`Modo: ${mode} | Ferramentas: ${toolCount}`), footerText, '-'.repeat(cols)];
    const header = [withEye(color('38;5;220;48;5;16;1', fit(heading, leftW)), 0)];
    if (narrow && headRows > 1) header.push(color('38;5;214;48;5;16', fit(details[2], cols)));
    else details.forEach((detail, i) => header.push(i === details.length - 1 ? color('38;5;214;48;5;16', fit(detail, cols)) : withEye(color('38;5;214;48;5;16', fit(detail, leftW)), i + 1)));
    let body = lineWrap(history, cols);
    if (body.length > bodyHeight) { const maxScroll = body.length - bodyHeight; scroll = Math.max(0, Math.min(scroll, maxScroll)); body = body.slice(Math.max(0, maxScroll - scroll), Math.max(0, maxScroll - scroll) + bodyHeight); }
    else scroll = 0;
    const lines = [...header, ...Array.from({ length: bodyHeight }, (_, i) => color(diffLineColor(body[i] ?? '', plain) ?? '38;5;252;48;5;16', fit(body[i] ?? '', cols)))];
    lines.push(color('38;5;214;48;5;16', fit(`Status: ${showEye ? '' : `${miniEye(eyeState, eyeTick)} `}${status || 'Pronto'}`, cols)));
    if (questionActive) {
      lines.push(color('38;5;220;48;5;16', fit(`Pergunta: ${pendingQuestion.prompt}`, cols)));
      lines.push(color('38;5;252;48;5;16', fit('> ', cols)));
    } else lines.push(color('38;5;214;48;5;16', fit(footerText, cols)));
    const content = lines.slice(0, rows).map((line, i) => `${ESC}[${i + 1};1H${line}`).join('');
    output.write(`${HIDE}${ESC}[H${ESC}[2J${content}${RESET}`);
    if (questionActive) {
      output.write(`${ESC}[${rows};1H${ESC}[38;5;252;48;5;16m`);
      if (pendingQuestion.ready) rl?.prompt(true);
      output.write(SHOW);
    }
  }
  let redrawTimer = null, lastFrame = 0;
  function redraw() { if (redrawTimer) { clearTimeout(redrawTimer); redrawTimer = null; } if (started && !closed) { lastFrame = Date.now(); frame(); } }
  // Streaming/status: no máximo ~13 quadros/s no CPU fraco; o quadro final sai no endStream/write.
  function redrawSoon() {
    if (!started || closed || redrawTimer) return;
    const wait = Math.max(0, 75 - (Date.now() - lastFrame));
    if (!wait) { redraw(); return; }
    redrawTimer = setTimeout(() => { redrawTimer = null; redraw(); }, wait);
    redrawTimer.unref?.();
  }
  // Redesenha só as linhas do olho. ESC 7 / ESC 8 guardam e restauram cursor e atributos,
  // então o prompt e o texto digitado não são afetados.
  function paintEye() {
    if (!started || closed || plain || !eyeLayout) return;
    let text = `${ESC}7`;
    for (let y = 0; y < EYE_HEIGHT; y++) text += `${ESC}[${y + 1};${eyeLayout.col}H${eyeRow(eyeState, eyeTick, y)}`;
    output.write(`${text}${ESC}8`);
  }
  function advanceEye(steps = 1) { if (!closed) { eyeTick += Number.isFinite(steps) ? Math.trunc(steps) : 1; paintEye(); } return api; }
  function setEye(state) { const next = normalizeEyeState(state); if (!closed && next !== eyeState) { eyeState = next; eyeTick = 0; redraw(); } return api; }
  function append(kind, text) {
    const roles = { system: 'SISTEMA', assistant: 'ORUS', user: 'VOCÊ', tool: 'FERRAMENTA', approval: 'CONFIRMAR', error: 'ERRO', warning: 'AVISO' };
    const prefix = kind ? `[${roles[kind] || clean(kind)}] ` : '';
    history.push(...`${prefix}${clean(text)}`.split('\n'));
    let joined = history.join('\n');
    if (joined.length > MAX_HISTORY) joined = joined.slice(joined.length - MAX_HISTORY);
    let bounded = joined.split('\n');
    if (bounded.length > MAX_LINES) bounded = bounded.slice(-MAX_LINES);
    history.splice(0, history.length, ...bounded); scroll = 0;
  }
  function finishQuestion(error) { if (pendingQuestion) { const p = pendingQuestion; p.cleanup?.(); pendingQuestion = undefined; p.reject(error); } }
  function close() {
    if (closed) return;
    closed = true;
    finishQuestion(Object.assign(new Error('TUI fechada antes da resposta.'), { code: 'ERR_USE_AFTER_CLOSE' }));
    if (resizeHandler) output.off?.('resize', resizeHandler);
    if (sigintHandler) rl?.off?.('SIGINT', sigintHandler);
    if (inputEndHandler) input.off?.('end', inputEndHandler);
    for (const [signal, handler] of processSignalHandlers) process.off(signal, handler);
    processSignalHandlers.clear();
    if (keypressHandler) input.off?.('keypress', keypressHandler);
    if (eyeTimer) { clearInterval(eyeTimer); eyeTimer = undefined; }
    if (rl) { rl.removeAllListeners(); rl.close(); rl = undefined; }
    if (started && !plain) output.write(`${SHOW}${ALT_OFF}${RESET}`);
    if (started && input.isTTY && typeof input.setRawMode === 'function') input.setRawMode(false);
    started = false;
  }
  function keypress(_str, key = {}) {
    if (closed) return;
    if (key.name === 'pageup') scroll += Math.max(1, terminalSize().rows - 6);
    else if (key.name === 'pagedown') scroll = Math.max(0, scroll - Math.max(1, terminalSize().rows - 6));
    else return;
    redraw();
  }
  function start() {
    if (closed) throw Object.assign(new Error('TUI fechada.'), { code: 'ERR_USE_AFTER_CLOSE' });
    if (started) return api;
    started = true; plain = false;
    output.write(`${ALT_ON}${HIDE}`);
    if (input.isTTY && typeof input.setRawMode === 'function') input.setRawMode(true);
    const rlOutput = new Writable({ write(chunk, _encoding, callback) { if (!pendingQuestion?.sensitive) output.write(chunk); callback(); } });
    Object.assign(rlOutput, { isTTY: Boolean(output.isTTY), columns: output.columns, rows: output.rows });
    // Node 24 expõe historySize somente como getter. O histórico visual saneado
    // é independente; entradas de perguntas nunca precisam de histórico readline.
    rl = readline.createInterface({ input, output: rlOutput, terminal: true, prompt: '> ', historySize: 0 });
    rl.once('close', close);
    readline.emitKeypressEvents(input, rl);
    resizeHandler = () => { rlOutput.columns = output.columns; rlOutput.rows = output.rows; redraw(); };
    sigintHandler = () => { close(); onInterrupt(130); };
    inputEndHandler = () => close(); keypressHandler = keypress;
    output.on?.('resize', resizeHandler); rl.on('SIGINT', sigintHandler);
    input.on?.('end', inputEndHandler); input.on?.('keypress', keypressHandler);
    for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
      const handler = () => { close(); onInterrupt(code); };
      processSignalHandlers.set(signal, handler); process.on(signal, handler);
    }
    if (eyeEnabled && animated) { eyeTimer = setInterval(() => advanceEye(1), EYE_TICK_MS); eyeTimer.unref?.(); }
    redraw(); return api;
  }
  function write(kind, text) { if (closed) throw Object.assign(new Error('TUI fechada.'), { code: 'ERR_USE_AFTER_CLOSE' }); append(kind, text); redraw(); return api; }
  function beginStream() { streaming = true; append('assistant', '[prévia] '); redraw(); return api; }
  function appendStream(text) {
    if (!streaming || closed) throw new Error('Prévia não está ativa.');
    // Fragmentos já sanitizados pelo host; repetir saneamento mantém a fronteira TUI.
    const tail = history.pop() ?? '';
    append('', tail + clean(text)); redrawSoon(); return api;
  }
  function endStream() { streaming = false; redraw(); return api; }
  // O estado do olho é inferido do texto do status, a menos que o chamador informe um explícito.
  function setStatus(text, state) { if (!closed) { status = clean(text).replace(/\n/g, ' '); const next = normalizeEyeState(state ?? eyeStateFromStatus(status)); if (next !== eyeState) { eyeState = next; eyeTick = 0; } redraw(); } return api; }
  function question(prompt, { signal, sensitive = false } = {}) {
    if (closed) return Promise.reject(Object.assign(new Error('TUI fechada.'), { code: 'ERR_USE_AFTER_CLOSE' }));
    if (signal?.aborted) return Promise.reject(signal.reason ?? Object.assign(new Error('Pergunta cancelada.'), { name: 'AbortError' }));
    if (!started) start();
    if (pendingQuestion) return Promise.reject(new Error('Uma pergunta já está ativa.'));
    return new Promise((resolve, reject) => {
      const p = { resolve, reject, prompt: clean(prompt), ready: false, sensitive, cleanup: null };
      pendingQuestion = p;
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
        if (sensitive && rl) { rl.history.length = 0; rl.line = ''; rl.cursor = 0; }
        if (pendingQuestion === p) pendingQuestion = undefined;
      };
      p.cleanup = cleanup;
      const onAbort = () => {
        cleanup(); redraw();
        reject(signal.reason ?? Object.assign(new Error('Pergunta cancelada.'), { name: 'AbortError' }));
      };
      if (sensitive) rl.history.length = 0;
      signal?.addEventListener('abort', onAbort, { once: true });
      redraw();
      p.ready = true;
      rl.question('> ', { signal }, answer => {
        if (pendingQuestion !== p || closed) return;
        cleanup();
        if (sensitive && rl) { rl.history.length = 0; rl.line = ''; rl.cursor = 0; }
        if (!sensitive) { append('Pergunta', p.prompt); append('Você', answer); }
        redraw(); resolve(answer);
      });
    });
  }

  const api = { start, write, beginStream, appendStream, endStream, setStatus, setEye, advanceEye, question, close, get closed() { return closed; }, get eyeState() { return eyeState; }, get eyeVisible() { return eyeLayout !== null; }, setContext(values = {}) { if (values.mode !== undefined) mode = clean(values.mode); if (Number.isInteger(values.toolCount)) toolCount = values.toolCount; redraw(); return api; } };
  return api;
}
