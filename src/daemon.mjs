import fs from 'node:fs/promises';
import { constants as C } from 'node:fs';

async function readTaskFile(file) {
  const fd = await fs.open(file, C.O_RDONLY | C.O_NOFOLLOW);
  try {
    const st = await fd.stat();
    if (!st.isFile() || st.nlink !== 1 || st.size > 128 * 1024) throw new Error('Arquivo de tarefa inválido ou maior que 128 KiB.');
    const bytes = await fd.readFile();
    if (bytes.length > 128 * 1024 || bytes.includes(0)) throw new Error('Arquivo de tarefa inválido.');
    const prompt = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!prompt.trim() || prompt.length > 24000) throw new Error('Tarefa precisa conter de 1 a 24000 caracteres.');
    return prompt;
  } finally { await fd.close(); }
}

export async function runDaemon({ runtime, intervalSeconds, taskFile, run, sleep = runtime.wait, now = () => new Date(), onError = () => {}, maxCycles = Infinity }) {
  if (!Number.isSafeInteger(intervalSeconds) || intervalSeconds < 300 || !Number.isSafeInteger(intervalSeconds * 1000)) throw new RangeError('intervalSeconds deve ser inteiro de pelo menos 300 segundos.');
  if (!runtime || typeof runtime.checkStop !== 'function' || typeof runtime.readState !== 'function' || typeof runtime.log !== 'function') throw new TypeError('runtime inválido.');
  if (typeof run !== 'function' || typeof taskFile !== 'string' || !taskFile) throw new TypeError('taskFile e run são obrigatórios.');
  if (!(maxCycles === Infinity || (Number.isSafeInteger(maxCycles) && maxCycles >= 0))) throw new RangeError('maxCycles inválido.');
  let executions = 0, cycles = 0;
  while (cycles < maxCycles) {
    await runtime.checkStop();
    const state = await runtime.readState();
    const execution = state.executions + 1;
    if (!Number.isSafeInteger(execution)) throw new Error('Contador de execuções excedeu o limite.');
    cycles++;
    let summary = '', status = 'ok';
    try {
      const prompt = await readTaskFile(taskFile);
      await runtime.checkStop();
      const result = await run({ prompt, state, execution });
      summary = typeof result === 'string' ? result : result?.summary;
      if (typeof summary !== 'string') throw new Error('Ciclo deve retornar uma string ou {summary:string}.');
    } catch (e) {
      if (['EmergencyStop', 'SafetyError'].includes(e.name)) throw e;
      status = 'error'; summary = e?.message ?? String(e);
    }
    summary = String(runtime.redact(summary)).slice(0, 2000);
    await runtime.checkStop();
    const updated = { lastExecution: now().toISOString(), executions: execution, lastResult: { status, summary } };
    await runtime.writeState(updated);
    await runtime.log({ tool: 'cycle', args: { execution }, result: { status, summary }, approval: 'not_required' });
    executions++;
    if (status === 'error') await onError(new Error(summary), { execution, state: updated });
    if (cycles < maxCycles) await sleep(intervalSeconds * 1000);
  }
  return { executions, cycles };
}
