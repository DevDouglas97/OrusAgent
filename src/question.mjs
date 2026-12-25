const MAX_HEADER = 120;
const MAX_QUESTION = 4000;
const MAX_CHOICES = 12;
const MAX_LABEL = 120;
const MAX_DESCRIPTION = 500;

export const definition = {
  type: 'function',
  function: {
    name: 'question',
    description: 'Esclarece um requisito com uma pergunta, header curto e escolhas opcionais. O usuário pode escolher ou digitar texto. Nunca peça segredos: a resposta volta à API. Não autoriza arquivos, processos ou permissões. Sem terminal ou em ciclo retorna inputRequired; cancelamento não deve ser respondido pelo modelo.',
    parameters: {
      type: 'object',
      properties: {
        header: { type: 'string', minLength: 1, maxLength: MAX_HEADER },
        question: { type: 'string', minLength: 1, maxLength: MAX_QUESTION },
        choices: { type: 'array', maxItems: MAX_CHOICES, items: { type: 'object', properties: { label: { type: 'string', minLength: 1, maxLength: MAX_LABEL }, description: { type: 'string', maxLength: MAX_DESCRIPTION } }, required: ['label'], additionalProperties: false } },
      },
      required: ['header', 'question'], additionalProperties: false,
    },
  },
};

function validate(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return 'args deve ser um objeto.';
  if (Object.keys(args).some(k => !['header', 'question', 'choices'].includes(k))) return 'Campo extra não permitido.';
  if (typeof args.header !== 'string' || !args.header.trim() || args.header.length > MAX_HEADER) return `header deve ser texto de 1 a ${MAX_HEADER} caracteres.`;
  if (typeof args.question !== 'string' || !args.question.trim() || args.question.length > MAX_QUESTION) return `question deve ser texto de 1 a ${MAX_QUESTION} caracteres.`;
  if (args.choices !== undefined) {
    if (!Array.isArray(args.choices) || args.choices.length > MAX_CHOICES) return `choices deve ter até ${MAX_CHOICES} opções.`;
    for (const c of args.choices) {
      if (!c || typeof c !== 'object' || Array.isArray(c) || Object.keys(c).some(k => !['label', 'description'].includes(k))) return 'Cada choice deve conter somente label e description opcionais.';
      if (typeof c.label !== 'string' || !c.label.trim() || c.label.length > MAX_LABEL) return `label deve ter de 1 a ${MAX_LABEL} caracteres.`;
      if (c.description !== undefined && (typeof c.description !== 'string' || c.description.length > MAX_DESCRIPTION)) return `description deve ter até ${MAX_DESCRIPTION} caracteres.`;
    }
  }
  return null;
}
const cancelled = () => ({ answer: '', answered: false, cancelled: true });

export function createQuestionHandler({ interactive = false, ask, emit = () => {}, checkStop = async () => {}, sanitize } = {}) {
  if (interactive && typeof ask !== 'function') throw new TypeError('ask é obrigatório no modo interativo.');
  const clean = value => {
    try { const out = typeof sanitize === 'function' ? sanitize(String(value)) : String(value); return String(out ?? '').replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|.)/g, '').replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' '); }
    catch { return '[conteúdo omitido]'; }
  };
  return async function handleQuestion(args = {}) {
    const invalid = validate(args);
    if (invalid) return { error: invalid, answered: false };
    await checkStop();
    if (!interactive) return { inputRequired: true, error: 'Uma resposta do usuário é necessária, mas não há terminal interativo.', answered: false };
    const choices = args.choices ?? [];
    const prompt = choices.length ? 'Resposta (número/rótulo/texto; /cancelar) > ' : 'Resposta (texto; /cancelar) > ';
    try { emit('system', `${clean(args.header)}\n${clean(args.question)}${choices.length ? `\n${choices.map((c, i) => `${i + 1}. ${clean(c.label)}${c.description ? ` — ${clean(c.description)}` : ''}`).join('\n')}` : ''}`); } catch {}
    const controller = new AbortController();
    let stopped;
    const stopPromise = new Promise((_, reject) => { stopped = reject; });
    const poll = setInterval(() => {
      Promise.resolve().then(checkStop).catch(error => { controller.abort(error); stopped(error); });
    }, 150);
    try {
      const answerPromise = Promise.resolve().then(() => ask(prompt, { signal: controller.signal, sensitive: true }));
      const raw = await Promise.race([answerPromise, stopPromise]);
      await checkStop();
      if (raw === undefined || raw === null || raw?.eof === true) return raw?.cancelled ? cancelled() : { inputRequired: true, error: 'A entrada terminou antes de uma resposta.', answered: false };
      const answer = clean(String(typeof raw === 'object' && Object.hasOwn(raw, 'answer') ? raw.answer ?? '' : raw)).trim();
      if (!answer) return { error: 'A resposta não pode estar vazia.', answered: false };
      if (answer.length > 8000) return { error: 'A resposta excede o limite de 8000 caracteres.', answered: false };
      if (answer === '/cancel' || answer === '/cancelar') return cancelled();
      const index = /^\d+$/.test(answer) ? Number(answer) - 1 : -1;
      let selected;
      if (index >= 0 && index < choices.length) selected = choices[index].label;
      else selected = choices.find(c => clean(c.label).trim().toLocaleLowerCase() === answer.toLocaleLowerCase())?.label;
      const result = { answer, answered: true };
      if (selected !== undefined) result.selected = clean(selected).trim();
      return result;
    } catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason ?? error;
      if (error?.code === 'ERR_USE_AFTER_CLOSE' || error?.code === 'EOF') return { inputRequired: true, error: 'A entrada terminou antes de uma resposta.', answered: false };
      throw error;
    } finally { clearInterval(poll); }
  };
}
