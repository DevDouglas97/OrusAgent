// Um processo faz no máximo cerca de 38 chamadas/minuto (intervalo de 1,6 s).
// Isso não coordena outras instâncias nem garante a cota compartilhada do provedor.
export function createRateLimiter({ wait, checkStop = async () => {}, now = () => Date.now(), minIntervalMs = 1600 }) {
  let last = -Infinity;
  return async () => {
    await checkStop();
    const delay = minIntervalMs - (now() - last);
    if (delay > 0) await wait(delay);
    await checkStop();
    last = now();
  };
}
