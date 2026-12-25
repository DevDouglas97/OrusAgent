// O olho de Orus: pixel art 11x5, cada pixel = 2 colunas de terminal com cor de
// fundo ANSI (256 cores). Não usa glifos, então não depende de fonte nem de locale.
// Todas as funções são puras; o TUI decide quando desenhar.
const ESC = '\x1b';
export const EYE_PIXELS_W = 11;
export const EYE_HEIGHT = 5;
export const PIXEL_COLS = 2;
export const EYE_WIDTH = EYE_PIXELS_W * PIXEL_COLS;
export const EYE_STATES = Object.freeze(['idle', 'thinking', 'tool', 'ask', 'error']);

// '.' fundo, 'G' contorno, 's' esclera. Íris, pupila e brilho são desenhados por cima.
const LENS = [
  '..GGGGGGG..',
  '.GsssssssG.',
  'GsssssssssG',
  '.GsssssssG.',
  '..GGGGGGG..',
];
const BG = 16;
const PALETTE = { '.': BG, G: 178, s: 230, P: 16, H: 231 };
const IRIS = { idle: 220, thinking: 220, tool: 226, ask: 208, error: 196 };
const SWEEP = [5, 3, 5, 7]; // posição horizontal do centro da íris enquanto pensa
const BLINK_PERIOD = 18;

export function normalizeEyeState(state) { return EYE_STATES.includes(state) ? state : 'idle'; }

// Escolhe o estado do olho a partir do texto de status que o host já usa.
export function eyeStateFromStatus(text) {
  const t = String(text ?? '').toLowerCase();
  if (/erro|interrompid|falh/.test(t)) return 'error';
  if (/aprova|confirma|digite sim|pergunta/.test(t)) return 'ask';
  if (/ferramenta/.test(t)) return 'tool';
  if (/\bapi\b|preparando|pensando|aguardando resposta/.test(t)) return 'thinking';
  return 'idle';
}

// 0 = aberto, 1 = meio fechado, 2 = fechado. Só o estado ocioso pisca, a cada ~6 s.
export function blinkPhase(state, tick) {
  if (normalizeEyeState(state) !== 'idle') return 0;
  const t = ((Math.trunc(tick) % BLINK_PERIOD) + BLINK_PERIOD) % BLINK_PERIOD;
  // A piscada ocorre no fim do ciclo, para o olho sempre começar aberto.
  const at = BLINK_PERIOD - 3;
  return t === at || t === at + 2 ? 1 : t === at + 1 ? 2 : 0;
}

function irisCenter(state, tick) {
  if (state === 'thinking') return SWEEP[((Math.trunc(tick) % SWEEP.length) + SWEEP.length) % SWEEP.length];
  return 5;
}

// Matriz de códigos de cor (números 256-cores), EYE_HEIGHT linhas x EYE_PIXELS_W colunas.
export function eyePixels(state = 'idle', tick = 0) {
  state = normalizeEyeState(state);
  const phase = blinkPhase(state, tick);
  const grid = LENS.map(row => [...row].map(ch => PALETTE[ch]));
  if (phase === 2) {
    const closed = Array.from({ length: EYE_HEIGHT }, () => Array(EYE_PIXELS_W).fill(BG));
    closed[2] = closed[2].map((_, x) => (x >= 1 && x <= 9 ? PALETTE.G : BG));
    return closed;
  }
  if (phase === 1) {
    // Pálpebra descendo: sem a primeira e a última linha da lente.
    grid[1] = grid[1].map(c => (c === PALETTE.s ? PALETTE.G : c));
    grid[3] = grid[3].map(c => (c === PALETTE.s ? PALETTE.G : c));
    return grid.map((row, y) => (y === 0 || y === 4 ? row.map(() => BG) : row));
  }
  const iris = IRIS[state];
  const bright = state === 'ask' && Math.trunc(tick) % 2 === 1 ? 214 : state === 'tool' && Math.trunc(tick) % 2 === 1 ? 220 : iris;
  const cx = irisCenter(state, tick);
  for (let y = 1; y <= 3; y++) for (let x = cx - 1; x <= cx + 1; x++) grid[y][x] = bright;
  grid[2][cx] = PALETTE.P;
  if (state !== 'error') grid[1][cx - 1] = PALETTE.H;
  return grid;
}

// Uma linha do olho, com ANSI de fundo, exatamente EYE_WIDTH colunas visíveis.
export function eyeRow(state, tick, y) {
  const row = eyePixels(state, tick)[y];
  if (!row) return ' '.repeat(EYE_WIDTH);
  let out = '', i = 0;
  while (i < row.length) {
    let j = i; while (j < row.length && row[j] === row[i]) j++;
    out += `${ESC}[48;5;${row[i]}m${' '.repeat((j - i) * PIXEL_COLS)}`;
    i = j;
  }
  return out + `${ESC}[0m`;
}

// Olho minúsculo (ASCII) para terminais pequenos demais para o desenho completo.
export function miniEye(state = 'idle', tick = 0) {
  state = normalizeEyeState(state);
  if (blinkPhase(state, tick) === 2) return '(-)';
  return { idle: '(o)', thinking: '(O)', tool: '(*)', ask: '(?)', error: '(x)' }[state];
}
