// Contador local de requisições por minuto (janela deslizante de 60 s).
// Só conta as chamadas deste processo; não enxerga outras instâncias nem a cota real do provedor.
export function createQuotaMonitor({ limit, now = () => Date.now(), warnRatio = 0.8, windowMs = 60000 } = {}) {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('limit deve ser inteiro >= 1');
  const stamps = [];
  let warned = false;
  const trim = () => { const cut = now() - windowMs; while (stamps.length && stamps[0] <= cut) stamps.shift(); };
  return {
    // Registra uma requisição prestes a sair; devolve a situação atual.
    record() {
      trim(); stamps.push(now());
      const count = stamps.length, threshold = Math.ceil(limit * warnRatio);
      const near = count >= threshold;
      const warn = near && !warned;
      if (warn) warned = true;
      if (!near) warned = false;
      return { count, limit, near, warn, over: count > limit, message: near ? `Cota: ${count} de ${limit} requisições no último minuto${count > limit ? ' (limite do plano ultrapassado; espere ou troque de provedor)' : ' — perto do limite; um 429 é provável'}.` : '' };
    },
    count() { trim(); return stamps.length; },
  };
}
