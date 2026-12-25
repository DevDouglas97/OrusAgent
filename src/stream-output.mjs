import { usableSecrets } from './runtime.mjs';
const MAX_BYTES = 2 * 1024 * 1024;
const REDACTED = '[REDACTED]';

/** Remove terminal control sequences and other terminal-active Unicode controls. */
export function sanitizeTerminal(text) {
  text = String(text);
  // Remover sequências completas OU pendentes; nunca deixar o corpo de OSC/DCS
  // aparecer enquanto ainda pode se tornar uma sequência de controle.
  text = text.replace(/(?:\x1b\]|\x9d)[\s\S]*?(?:\x07|\x1b\\|\x9c|$)/g, '')
    .replace(/(?:\x1b[P_X^]|[\x90\x98\x9e\x9f])[\s\S]*?(?:\x1b\\|\x9c|$)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*(?:[@-~]|$)/g, '')
    .replace(/\x1b[ -/]*(?:[@-~]|$)/g, '')
    .replace(/\x1b/g, '')
    .replace(/\r\n?/g, '\n').replace(/\t/g, '    ');
  return text.replace(/[\u0080-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u0000-\u0008\u000b-\u001f\u007f]/g, '');
}

function redact(text, secrets) {
  for (const secret of secrets) text = text.split(secret).join(REDACTED);
  return text.replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/((?:api[_-]?key|token|password|passwd|senha|secret)\s*["']?\s*[:=]\s*["']?)([^\s,;"']+)/gi, `$1${REDACTED}`);
}

export function createStreamOutput({ sanitize = value => value, secretValues = [], onText = () => {} } = {}) {
  const secrets = usableSecrets(secretValues);
  let raw = '', emitted = '', finished = false, discarded = false;
  const safeCumulative = () => {
    const result = sanitizeTerminal(redact(raw, secrets));
    const custom = sanitize(result);
    return redact(sanitizeTerminal(typeof custom === 'string' ? custom : String(custom ?? '')), secrets);
  };
  function release(final = false) {
    const clean = safeCumulative();
    if (!clean.startsWith(emitted)) { discarded = true; raw = ''; emitted = ''; throw new Error('Sanitização alterou uma prévia já emitida; saída interrompida.'); }
    let cut = clean.length;
    if (!final) {
      // A secret can begin at any point in this suffix; retain max secret length plus room for regex prefixes.
      cut = Math.max(0, cut - Math.max(96, ...secrets.map(s => s.length)));
      // Only release through complete words to avoid awkward character-by-character output.
      const boundary = clean.lastIndexOf(' ', cut);
      const nl = clean.lastIndexOf('\n', cut);
      const tab = clean.lastIndexOf('\t', cut);
      cut = Math.max(boundary, nl, tab, clean.lastIndexOf('. ', cut) + 1, clean.lastIndexOf(', ', cut) + 1);
      // Retain an unfinished terminal escape, even when malformed or extremely long.
      const esc = clean.lastIndexOf('\x1b', cut);
      if (esc >= 0 && !/[ -~]/.test(clean.slice(esc + 1).at(-1) ?? '')) cut = Math.min(cut, esc);
      // Preserve the tail of an unfinished credential assignment/Bearer value.
      const cred = clean.slice(0, cut).match(/\b(?:Bearer|api[_-]?key|token|password|passwd|senha|secret)\s*(?:[:=]\s*)?[^\s,;"']*$/i);
      if (cred) cut = Math.min(cut, cred.index);
    }
    if (cut > emitted.length) {
      const delta = clean.slice(emitted.length, cut);
      if (delta) { onText(delta); emitted += delta; }
    }
  }
  return {
    push(fragment) {
      if (finished || discarded) throw new Error('Prévia já encerrada.');
      if (typeof fragment !== 'string') throw new TypeError('Fragmento de prévia deve ser texto.');
      if (Buffer.byteLength(raw) + Buffer.byteLength(fragment) > MAX_BYTES) { discarded = true; raw = ''; throw new Error('Prévia excede o limite de 2 MiB.'); }
      raw += fragment;
      release(false);
    },
    finish() {
      if (finished || discarded) return;
      finished = true;
      release(true);
    },
    discard() { discarded = true; raw = ''; emitted = ''; }
  };
}
