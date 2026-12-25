import test from 'node:test';
import assert from 'node:assert/strict';
import { definition, createQuestionHandler } from '../src/question.mjs';

test('definition and validation reject overlimits and extra fields', async () => {
  assert.equal(definition.function.name, 'question');
  const h = createQuestionHandler({ interactive: true, ask: async () => 'x' });
  assert.match((await h({ header: '', question: 'q' })).error, /header/);
  assert.match((await h({ header: 'h', question: 'q', extra: 1 })).error, /extra/);
  assert.match((await h({ header: 'h', question: 'q', choices: [{ label: 'x', nope: true }] })).error, /choice/);
  assert.match((await h({ header: 'h', question: 'q', choices: Array(13).fill({ label: 'x' }) })).error, /12/);
});
test('choice by number or label, and free text always works', async () => {
  for (const [given, expected] of [['2', 'No'], ['yes', 'Yes'], ['a free response', undefined]]) {
    const h = createQuestionHandler({ interactive: true, ask: async prompt => { assert.match(prompt, /^Resposta \(/); return given; } });
    const result = await h({ header: 'Question', question: 'Choose', choices: [{ label: 'Yes' }, { label: 'No', description: 'second' }] });
    assert.equal(result.answer, given); assert.equal(result.selected, expected); assert.equal(result.answered, true);
  }
});
test('noninteractive returns inputRequired without asking; cancel forms are explicit', async () => {
  let asked = false;
  const h = createQuestionHandler({ ask: async () => { asked = true; } });
  assert.equal((await h({ header: 'H', question: 'Q' })).inputRequired, true); assert.equal(asked, false);
  for (const word of ['/cancel', '/cancelar']) { const result = await createQuestionHandler({ interactive: true, ask: async () => word })({ header: 'H', question: 'Q' }); assert.equal(result.cancelled, true); }
});
test('EOF is inputRequired and stop check aborts pending ask', async () => {
  const eof = await createQuestionHandler({ interactive: true, ask: async () => ({ eof: true }) })({ header: 'H', question: 'Q' }); assert.equal(eof.inputRequired, true);
  let checks = 0, signal;
  const h = createQuestionHandler({ interactive: true, ask: (_p, options) => { signal = options.signal; return new Promise(() => {}); }, checkStop: async () => { if (++checks > 1) throw new Error('stopped'); } });
  await assert.rejects(h({ header: 'H', question: 'Q' }), /stopped/); assert.equal(signal.aborted, true);
});
test('response is never emitted and prompt controls are scrubbed', async () => {
  const emitted = []; let prompt;
  const result = await createQuestionHandler({ interactive: true, ask: async p => { prompt = p; return 'secret-answer'; }, emit: x => emitted.push(x) })({ header: 'H\x1b[31m', question: 'Q' });
  assert.equal(result.answer, 'secret-answer'); assert.equal(emitted.length, 1); assert.equal(emitted[0], 'system'); assert.doesNotMatch(JSON.stringify(emitted), /secret-answer/); assert.doesNotMatch(JSON.stringify(emitted), /\x1b/); assert.match(prompt, /^Resposta \(/);
});

test('empty and oversized responses return explicit errors; answers and selected labels are sanitized', async () => {
  for (const [answer, pattern] of [['', /vazia/], ['x'.repeat(8001), /8000/]]) {
    const result = await createQuestionHandler({ interactive: true, ask: async () => answer })({ header: 'H', question: 'Q' });
    assert.equal(result.answered, false); assert.match(result.error, pattern);
  }
  const result = await createQuestionHandler({ interactive: true, ask: async () => ' Yes\u202e ' })({ header: 'H', question: 'Q', choices: [{ label: 'Yes\u202e' }] });
  assert.equal(result.answer, 'Yes'); assert.equal(result.selected, 'Yes');
});
