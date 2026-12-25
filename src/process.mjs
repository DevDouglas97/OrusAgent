import { spawn } from 'node:child_process';

// Limites operacionais, não isolamento: código aprovado mantém permissões do usuário.
// 0.2.19: ambiente por allowlist, semáforo (1 subprocesso por vez), abort/PARAR
// matando o grupo e saída com cauda em bytes (sem custo quadrático em flood).
const ENV_ALLOW = ['PATH', 'HOME', 'LANG', 'TZ', 'TMPDIR', 'TERM', 'USER', 'LOGNAME', 'SHELL'];
export function childEnv(source = process.env) {
  const env = {};
  for (const key of ENV_ALLOW) if (typeof source[key] === 'string') env[key] = source[key];
  for (const key of Object.keys(source)) if (/^LC_/.test(key) && typeof source[key] === 'string') env[key] = source[key];
  env.NO_COLOR = '1';
  env.PYTHONDONTWRITEBYTECODE = '1';
  return env;
}

export function createProcessRunner(root, { checkStop = null } = {}) {
  let queue = Promise.resolve();
  function runOnce(program, args, { timeoutMs = 60000, maxOutput = 24000, signal = null, cwd = root } = {}) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw new Error('Timeout inválido.');
    if (!Number.isInteger(maxOutput) || maxOutput < 1 || maxOutput > 24000) throw new Error('Limite de saída inválido.');
    return new Promise(resolve => {
      const child = spawn(program, args, { cwd, env: childEnv(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let tail = Buffer.alloc(0), timedOut = false, truncated = false, settled = false, aborted = false;
      const output = () => tail.toString('utf8');
      const finish = result => { if (!settled) { settled = true; clearTimeout(timer); if (poll) clearInterval(poll); signal?.removeEventListener?.('abort', onAbort); resolve(result); } };
      const killGroup = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} } };
      const add = data => {
        const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (tail.length + chunk.length > maxOutput) truncated = true;
        tail = chunk.length >= maxOutput ? chunk.subarray(chunk.length - maxOutput) : Buffer.concat([tail, chunk]).subarray(-maxOutput);
      };
      child.stdout.on('data', add);
      child.stderr.on('data', add);
      const timer = setTimeout(() => { timedOut = true; killGroup(); child.stdout.destroy(); child.stderr.destroy(); finish({ code: null, signal: 'SIGKILL', timedOut, output: output(), truncated }); }, timeoutMs);
      const onAbort = () => { aborted = true; killGroup(); };
      signal?.addEventListener?.('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
      const poll = checkStop ? setInterval(() => { checkStop().catch(() => { aborted = true; killGroup(); }); }, 250) : null;
      poll?.unref?.();
      child.on('error', error => finish({ code: null, signal: null, timedOut, output: output(), truncated, error: error.message, ...(aborted ? { aborted: true } : {}) }));
      child.on('close', (code, sig) => finish({ code, signal: sig, timedOut, output: output(), truncated, ...(aborted ? { aborted: true, error: 'Processo interrompido (PARAR/abort).' } : {}) }));
    });
  }
  return function runProcess(program, args, options = {}) {
    const run = queue.then(() => runOnce(program, args, options), () => runOnce(program, args, options));
    queue = run.then(() => {}, () => {});
    return run;
  };
}
