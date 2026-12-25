import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { EYE_HEIGHT, EYE_PIXELS_W, EYE_STATES, EYE_WIDTH, blinkPhase, eyePixels, eyeRow, eyeStateFromStatus, miniEye, normalizeEyeState } from '../src/eye.mjs';
import { EYE_MIN_COLS, EYE_MIN_ROWS, createTui } from '../src/tui.mjs';

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const visible = text => text.replace(ANSI, '');

class FakeInput extends PassThrough { constructor() { super(); this.isTTY = true; this.setRawMode = () => {}; } }
class FakeOutput extends PassThrough {
  constructor(columns = 100, rows = 22) { super(); this.isTTY = true; this.columns = columns; this.rows = rows; this.data = ''; this.on('data', b => { this.data += b.toString(); }); }
  clear() { this.data = ''; }
}
function tui({ columns = 100, rows = 22, ...opts } = {}) {
  const input = new FakeInput(), output = new FakeOutput(columns, rows);
  const ui = createTui({ input, output, version: '0.2.15', project: '/p', model: 'm', mode: 'MANUAL', animate: false, onInterrupt() {}, env: {}, ...opts });
  return { input, output, ui };
}
// Linhas do último quadro completo, sem ANSI, indexadas pela linha da tela.
function lastFrame(data) {
  const start = data.lastIndexOf('\x1b[H\x1b[2J');
  assert.ok(start >= 0, 'nenhum quadro completo encontrado');
  const out = {};
  for (const m of data.slice(start).matchAll(/\x1b\[(\d+);1H([^\x1b]*(?:\x1b\[[0-?]*[ -/]*[@-~][^\x1b]*)*?)(?=\x1b\[\d+;1H|$)/g)) out[Number(m[1])] = visible(m[2]);
  return out;
}

test('o olho tem 5 linhas de exatamente 22 colunas em todos os estados e ticks', () => {
  assert.equal(EYE_WIDTH, 22); assert.equal(EYE_HEIGHT, 5); assert.equal(EYE_PIXELS_W, 11);
  for (const state of EYE_STATES) for (let tick = 0; tick < 40; tick++) for (let y = 0; y < EYE_HEIGHT; y++) {
    const row = eyeRow(state, tick, y);
    assert.equal(visible(row).length, EYE_WIDTH, `${state}/${tick}/${y}`); assert.equal(visible(row).trim(), '', 'só espaços com cor de fundo');
    assert.ok(row.endsWith('\x1b[0m'), 'cada linha termina restaurando os atributos');
  }
  assert.equal(visible(eyeRow('idle', 0, 9)).length, EYE_WIDTH);
});

test('estados desconhecidos viram idle e a inferência por status cobre os textos do host', () => {
  assert.equal(normalizeEyeState('nada'), 'idle'); assert.equal(normalizeEyeState(undefined), 'idle'); assert.equal(normalizeEyeState('error'), 'error');
  const table = {
    'Pronto / aguardando pedido': 'idle', 'Aguardando API remota': 'thinking', 'Preparando tarefa': 'thinking', 'Ferramenta: read_file': 'tool',
    'Aguardando aprovação explícita / digite sim': 'ask', 'Tarefa interrompida / erro': 'error', 'Erro no ciclo / aguardando intervalo': 'error',
    'Ciclo concluído / aguardando intervalo': 'idle', 'Observação restrita pelo host': 'idle', 'Prévia offline / nenhuma ação': 'idle', 'capital rapidamente': 'idle', '': 'idle',
  };
  for (const [text, state] of Object.entries(table)) assert.equal(eyeStateFromStatus(text), state, text);
  assert.equal(eyeStateFromStatus(undefined), 'idle');
});

test('só o estado ocioso pisca, a piscada é curta e o olho sempre começa aberto', () => {
  assert.equal(blinkPhase('idle', 0), 0);
  const phases = Array.from({ length: 18 }, (_, t) => blinkPhase('idle', t));
  assert.deepEqual(phases, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 1]);
  assert.equal(blinkPhase('idle', 18), 0); assert.equal(blinkPhase('idle', 33), 1); assert.equal(blinkPhase('idle', -3), 1);
  for (const state of EYE_STATES.filter(s => s !== 'idle')) for (let t = 0; t < 40; t++) assert.equal(blinkPhase(state, t), 0, state);
});

test('geometria do olho: contorno, íris dentro da lente, cores por estado', () => {
  const BG = 16, OUTLINE = 178, IRIS = { idle: 220, thinking: 220, tool: 226, ask: 208, error: 196 };
  for (const state of EYE_STATES) for (let tick = 0; tick < 40; tick++) {
    const grid = eyePixels(state, tick);
    assert.equal(grid.length, EYE_HEIGHT); for (const row of grid) assert.equal(row.length, EYE_PIXELS_W);
    if (blinkPhase(state, tick) === 0) {
      assert.equal(grid[2][0], OUTLINE); assert.equal(grid[2][10], OUTLINE);
      for (const [y, x] of [[0, 0], [0, 10], [4, 0], [4, 10], [1, 0], [3, 10]]) assert.equal(grid[y][x], BG, `canto ${y},${x}`);
      for (let x = 2; x <= 8; x++) { assert.equal(grid[0][x], OUTLINE); assert.equal(grid[4][x], OUTLINE); }
      assert.equal(grid[2].filter(c => c === 16).length, 1, 'uma pupila');
    }
  }
  const colors = state => new Set(eyePixels(state, 0).flat());
  for (const [state, color] of Object.entries(IRIS)) if (state !== 'idle') assert.ok(colors(state).has(color), state);
  assert.ok(colors('idle').has(220)); assert.equal(colors('error').has(231), false, 'erro sem brilho');
});

test('ao pensar a íris varre três posições; piscar fecha o olho sem íris', () => {
  const center = tick => eyePixels('thinking', tick)[2].findIndex(c => c === 16);
  assert.deepEqual([0, 1, 2, 3, 4].map(center), [5, 3, 5, 7, 5]);
  const closed = eyePixels('idle', 16); const colors = new Set(closed.flat());
  assert.equal(colors.has(220), false); assert.equal(colors.has(230), false); assert.equal(closed[2].filter(c => c === 178).length, 9);
  assert.equal(closed[0].every(c => c === 16) && closed[4].every(c => c === 16), true);
  const half = eyePixels('idle', 15); assert.equal(new Set(half.flat()).has(220), false); assert.equal(half[0].every(c => c === 16), true);
});

test('miniEye devolve ASCII curto por estado', () => {
  assert.deepEqual(EYE_STATES.map(s => miniEye(s, 0)), ['(o)', '(O)', '(*)', '(?)', '(x)']);
  assert.equal(miniEye('idle', 16), '(-)'); assert.equal(miniEye('qualquer', 0), '(o)');
});

test('TUI: olho aparece à direita, o texto do cabeçalho continua inteiro e cada linha tem a largura do terminal', () => {
  const { ui, output } = tui({ project: '/home/u/projeto', model: 'nvidia/nemotron-3-ultra-550b-a55b', mode: 'MANUAL / digite sim' });
  ui.start(); ui.write('user', 'oi'); ui.setStatus('Pronto');
  assert.equal(ui.eyeVisible, true); assert.equal(ui.eyeState, 'idle');
  const frame = lastFrame(output.data);
  assert.equal(Object.keys(frame).length, 22);
  for (const [row, text] of Object.entries(frame)) assert.equal(text.length, 100, `linha ${row}`);
  assert.match(frame[1], /^ORUS 0\.2\.15 \/ AGENTE DE PROGRAMACAO\s+$/);
  assert.match(frame[2], /^Projeto: \/home\/u\/projeto/); assert.match(frame[3], /^Modelo: nvidia\/nemotron-3-ultra-550b-a55b/);
  assert.match(frame[4], /^Modo: MANUAL \/ digite sim \| Ferramentas: 15/); assert.match(frame[5], /^Enter enviar {2}Ctrl\+C sair/);
  assert.match(frame[6], /^-{100}$/, 'linha de traços inteira');
  assert.match(frame[21], /^Status: Pronto/, 'sem olho em miniatura quando o grande aparece');
  assert.match(output.data, new RegExp(`\\x1b\\[48;5;230m {2,}`), 'esclera desenhada');
  ui.close();
});

test('TUI: o olho some em terminais pequenos ou quando desligado, e a miniatura entra no status', () => {
  const small = tui({ columns: EYE_MIN_COLS - 1 }); small.ui.start(); small.ui.setStatus('Ferramenta: x');
  assert.equal(small.ui.eyeVisible, false); assert.match(lastFrame(small.output.data)[21], /^Status: \(\*\) Ferramenta: x/);
  small.output.clear(); small.ui.advanceEye(1); assert.equal(small.output.data, '', 'nada a pintar sem o olho'); small.ui.close();
  const short = tui({ rows: EYE_MIN_ROWS - 1 }); short.ui.start(); assert.equal(short.ui.eyeVisible, false); short.ui.close();
  const exact = tui({ columns: EYE_MIN_COLS, rows: EYE_MIN_ROWS }); exact.ui.start(); assert.equal(exact.ui.eyeVisible, true);
  for (const text of Object.values(lastFrame(exact.output.data))) assert.equal(text.length, EYE_MIN_COLS);
  exact.ui.close();
  for (const opts of [{ eye: false }, { env: { ORUS_NO_EYE: '1' } }, { env: { ORUS_NO_EYE: 'true' } }]) { const t = tui(opts); t.ui.start(); assert.equal(t.ui.eyeVisible, false, JSON.stringify(opts)); t.ui.close(); }
  const on = tui({ env: { ORUS_NO_EYE: '0' } }); on.ui.start(); assert.equal(on.ui.eyeVisible, true); on.ui.close();
});

test('TUI: o estado do olho segue o status, aceita estado explícito e ignora valores inválidos', () => {
  const { ui } = tui(); ui.start();
  ui.setStatus('Aguardando API remota'); assert.equal(ui.eyeState, 'thinking');
  ui.setStatus('Ferramenta: run_tests'); assert.equal(ui.eyeState, 'tool');
  ui.setStatus('Aguardando aprovação explícita / digite sim'); assert.equal(ui.eyeState, 'ask');
  ui.setStatus('Tarefa interrompida / erro'); assert.equal(ui.eyeState, 'error');
  ui.setStatus('qualquer coisa', 'thinking'); assert.equal(ui.eyeState, 'thinking');
  ui.setEye('inexistente'); assert.equal(ui.eyeState, 'idle'); ui.setEye('error'); assert.equal(ui.eyeState, 'error');
  ui.close(); ui.setEye('tool'); ui.setStatus('x'); ui.advanceEye(3); assert.equal(ui.eyeState, 'error', 'fechado não muda');
});

test('TUI: animação repinta só o olho, com cursor e atributos preservados, e para ao fechar', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { ui, output } = tui({ animate: true, env: {} }); ui.start(); ui.setStatus('Aguardando API remota');
  output.clear(); t.mock.timers.tick(350);
  assert.match(output.data, /^\x1b7(?:\x1b\[\d;79H(?:\x1b\[48;5;\d+m {2,})+\x1b\[0m){5}\x1b8$/, 'cinco linhas dentro de salvar/restaurar cursor');
  assert.doesNotMatch(output.data, /\x1b\[2J|\x1b\[H/, 'sem redesenhar a tela inteira');
  assert.doesNotMatch(output.data, /ORUS|Status/, 'nenhum texto reescrito');
  const first = output.data; output.clear(); t.mock.timers.tick(350); assert.notEqual(output.data, first, 'a íris se mexeu');
  output.clear(); t.mock.timers.tick(350 * 5); assert.equal((output.data.match(/\x1b7/g) ?? []).length, 5);
  ui.close(); output.clear(); t.mock.timers.tick(350 * 10); assert.equal(output.data, '', 'sem pintura depois de fechar');
});

test('TUI: ORUS_NO_ANIMATION e animate:false não criam temporizador', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  for (const opts of [{ animate: false }, { animate: undefined, env: { ORUS_NO_ANIMATION: '1' } }, { animate: true, eye: false }]) {
    const { ui, output } = tui(opts); ui.start(); output.clear(); t.mock.timers.tick(350 * 4); assert.equal(output.data, '', JSON.stringify(opts)); ui.close();
  }
});

test('TUI: animação durante pergunta não escreve resposta digitada nem mexe na pergunta sensível', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { ui, input, output } = tui({ animate: true }); ui.start();
  const pending = ui.question('Segredo?', { sensitive: true }); input.write('valor-secreto');
  output.clear(); t.mock.timers.tick(350 * 3);
  assert.doesNotMatch(output.data, /valor-secreto|Segredo/); assert.match(output.data, /\x1b7/);
  input.write('\n'); assert.equal(await pending, 'valor-secreto'); ui.close();
});

test('TUI: redimensionar para pequeno apaga o layout do olho e voltar a grande o restaura', () => {
  const { ui, output } = tui(); ui.start(); assert.equal(ui.eyeVisible, true);
  output.columns = 40; output.emit('resize'); assert.equal(ui.eyeVisible, false);
  output.clear(); ui.advanceEye(1); assert.equal(output.data, '');
  output.columns = 100; output.emit('resize'); assert.equal(ui.eyeVisible, true);
  output.clear(); ui.advanceEye(1); assert.match(output.data, /^\x1b7/); ui.close();
});
