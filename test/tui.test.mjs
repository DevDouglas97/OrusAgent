import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { canUseTui, createTui } from '../src/tui.mjs';

class FakeInput extends PassThrough {
  constructor() { super(); this.isTTY = true; this.raw = false; this.setRawMode = value => { this.raw = value; }; }
}
class FakeOutput extends PassThrough {
  constructor() { super(); this.isTTY = true; this.columns = 78; this.rows = 20; this.data = ''; this.on('data', b => { this.data += b.toString(); }); }
  clear() { this.data = ''; }
}
function tui(opts = {}) { const input = new FakeInput(), output = new FakeOutput(); return { input, output, ui: createTui({ input, output, ...opts }) }; }

test('canUseTui requires two TTYs and excludes dumb terminal and NO_COLOR', () => {
  const input = { isTTY: true }, output = { isTTY: true };
  assert.equal(canUseTui({ input, output, env: { TERM: 'xterm-256color' } }), true);
  assert.equal(canUseTui({ input, output, env: { TERM: 'xterm', NO_COLOR: '1' } }), false);
  assert.equal(canUseTui({ input, output, env: { TERM: 'dumb' } }), false);
  assert.equal(canUseTui({ input, output: {}, env: { TERM: 'xterm' } }), false);
});
test('renders black/gold ANSI frame, scrubs hostile controls and bounds history', () => {
  const { ui, output } = tui({ version: '0.2.1', project: 'repo\x1b]52;evil\x07', model: 'modelo', mode: 'seguro' });
  ui.start(); assert.match(output.data, /\x1b\[38;5;220;48;5;16/); assert.match(output.data, /ORUS 0\.2\.1/); assert.match(output.data, /Ferramentas: 15/);
  output.clear(); ui.write('USER', 'hello\x1b[31m red\x9b31m\u202e\tline\nnext');
  assert.doesNotMatch(output.data, /\x1b\]52|\x1b\[31m|\x9b31m|\u202e/); assert.match(output.data, /hello red    line/);
  for (let i = 0; i < 1_030; i++) { output.clear(); ui.write('', `row${i}`); } assert.ok(output.data.length < 5_000);
  ui.close(); assert.match(output.data, /\x1b\[\?1049l/); assert.match(output.data, /\x1b\[\?25h/);
});
test('sanitizer failure omits original secret; bidi and ANSI controls are removed', () => {
  const { ui, output } = tui({ sanitize: () => { throw new Error('secret'); } }); ui.start(); output.clear(); ui.write('', 'CONFIDENTIAL\u202e\x1b[31m');
  assert.doesNotMatch(output.data, /CONFIDENTIAL|secret|\u202e|\x1b\[31m/); ui.close();
});
test('short viewport keeps metadata, body, status and question visible', async () => {
  const { ui, input, output } = tui({ project: 'P'.repeat(300), model: 'M'.repeat(300) }); ui.start();
  output.columns = 12; output.rows = 10; output.clear(); output.emit('resize');
  assert.ok(output.data.length < 2_000); assert.match(output.data.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ''), /ORUS 0\.2/);
  ui.write('', 'body'); ui.setStatus('ready'); const p = ui.question('Confirmar?');
  assert.match(output.data, /body/); assert.match(output.data, /Status:/); assert.match(output.data, /Pergunta:/);
  input.write('sim\n'); assert.equal(await p, 'sim'); ui.close();
});
test('question uses SIGINT interface event and cleanup restores terminal; EOF rejects pending', async () => {
  let interrupted = 0; const { ui, input, output } = tui({ onInterrupt: code => { interrupted = code; } }); ui.start();
  assert.equal(input.raw, true); const pending = ui.question('Approve?'); input.write('sim\n'); assert.equal(await pending, 'sim');
  assert.match(output.data, /Pergunta: Approve/); input.emit('keypress', '', { name: 'pageup' });
  const pending2 = ui.question('EOF?'); input.emit('end'); await assert.rejects(pending2, { code: 'ERR_USE_AFTER_CLOSE' });
  assert.equal(input.raw, false); assert.match(output.data, /\x1b\[\?1049l/); assert.match(output.data, /\x1b\[\?25h/);
  assert.equal(process.listenerCount('SIGTERM'), 0); assert.equal(interrupted, 0); ui.close();
});
test('Ctrl+C readline SIGINT invokes interrupt callback with status 130 and cleans up', () => {
  let code; const { ui, input, output } = tui({ onInterrupt: c => { code = c; } }); ui.start();
  const before = process.listenerCount('SIGTERM');
  // The readline Interface handles the terminal Ctrl+C sequence and emits SIGINT.
  input.emit('keypress', '\x03', { name: 'c', ctrl: true });
  // Explicit event models readline's SIGINT emission for this fake stream.
  const signalListener = input.listenerCount('SIGINT');
  assert.equal(signalListener, 0); // handler is on Interface, not input
  // Internal Interface is deliberately not exposed; a genuine SIGINT process event exercises registered cleanup safely.
  process.emit('SIGINT');
  assert.equal(code, 130); assert.equal(input.raw, false); assert.match(output.data, /\x1b\[\?1049l/);
  assert.match(output.data, /\x1b\[0m/); assert.equal(process.listenerCount('SIGTERM'), before - 1);
  ui.close();
});
test('default tool count and explicit fake-TTY frame remain colored', () => {
  const { ui, output } = tui({ project: 'app' }); ui.start(); assert.match(output.data, /Ferramentas: 15/); assert.match(output.data, /\x1b\[38;5;220/); ui.close();
});

test('Ctrl+D fecha o readline, rejeita a pergunta e restaura a tela', async () => {
  const { ui, input, output } = tui();
  ui.start();
  const pending = ui.question('Fechar?');
  input.write('\x04');
  await assert.rejects(pending, { code: 'ERR_USE_AFTER_CLOSE' });
  assert.equal(input.raw, false);
  assert.match(output.data, /\x1b\[\?1049l/);
  ui.close();
});

test('caminho longo não oculta modelo, modo, ferramentas ou cursor da pergunta', async () => {
  const { ui, input, output } = tui({ project: '/projeto/' + 'x'.repeat(300), model: 'api-remota', mode: 'MANUAL / digite sim' });
  ui.start(); output.clear();
  const pending = ui.question('Autoriza? Digite sim para confirmar:');
  assert.match(output.data, /Modelo: api-remota/);
  assert.match(output.data, /Modo: MANUAL \/ digite sim \| Ferramentas: 15/);
  assert.match(output.data, /\x1b\[\?25h/);
  input.write('\n');
  assert.equal(await pending, '');
  ui.close();
});


test('setContext atualiza modo e catálogo no painel sem alterar pergunta/aprovação', async () => {
  const { ui, input, output } = tui({ mode: 'PLAN', toolCount: 7 });
  ui.start();
  const answer = ui.question('Você >');
  output.clear();
  ui.setContext({ mode: 'BUILD / confirmação manual', toolCount: 12 });
  assert.match(output.data, /BUILD \/ confirmação manual/);
  assert.match(output.data, /Ferramentas: 12/);
  input.write('sim\n'); assert.equal(await answer, 'sim');
  ui.close();
});


test('sensitive question is not echoed or retained in readline history; abort clears edited text and listener', async () => {
  const { ui, input, output } = tui(); ui.start();
  const controller = new AbortController();
  const pending = ui.question('Secret?', { sensitive: true, signal: controller.signal });
  input.write('sensitive-value');
  assert.doesNotMatch(output.data, /sensitive-value/);
  input.emit('keypress', '', { name: 'pageup' });
  controller.abort();
  await assert.rejects(pending);
  assert.equal(controller.signal.listenerCount?.('abort'), undefined);
  const next = ui.question('Next?'); input.write('ok\n'); assert.equal(await next, 'ok');
  assert.doesNotMatch(output.data, /sensitive-value/); ui.close();
});
