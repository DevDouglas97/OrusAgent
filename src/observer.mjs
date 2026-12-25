import fs from 'node:fs/promises';
import path from 'node:path';

const LIST_LIMIT = 16 * 1024;
const OUTPUT_LIMIT = 12_000;
const SERVICE = /^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,127}\.service$/;
const PLACEHOLDERS = new Set(['TODO.service', 'exemplo.service', 'example.service', 'servico.service', 'nome-do-servico.service']);
const validService = value => SERVICE.test(value) && !/@\.service$/.test(value);
const redactText = (value, redact) => {
  try { return String(redact(String(value))); } catch { return '[conteúdo ocultado]'; }
};

export async function collectObservation({ root, runProcess, checkStop = async () => {}, redact = x => x }) {
  if (typeof runProcess !== 'function') throw new TypeError('runProcess deve ser uma função.');
  root = await fs.realpath(root);
  const services = [];
  const observations = [];
  const warnings = [];
  let data;
  try {
    const file = path.join(root, 'servicos.txt');
    const stat = await fs.lstat(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) throw new Error('servicos.txt deve ser arquivo regular, sem links.');
    if (stat.size > LIST_LIMIT) throw new Error('servicos.txt excede 16 KiB.');
    const bytes = await fs.readFile(file);
    if (bytes.length > LIST_LIMIT || bytes.includes(0)) throw new Error('servicos.txt excede o limite ou contém NUL.');
    data = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    if (error.code !== 'ENOENT') warnings.push(`Lista de serviços indisponível: ${redactText(error.message, redact)}`);
    if (error.code === 'ENOENT') warnings.push('Lista de serviços pendente: servicos.txt não encontrado.');
    return { services, observations, warnings };
  }

  const candidates = [];
  for (const [index, raw] of data.split(/\r?\n/).entries()) {
    const entry = raw.trim();
    if (!entry || entry.startsWith('#')) continue;
    if (!validService(entry)) {
      warnings.push(`Linha ${index + 1} inválida; não executada: ${redactText(entry, redact)}`);
      continue;
    }
    if (PLACEHOLDERS.has(entry)) continue;
    candidates.push(entry);
  }
  if (candidates.length > 20) warnings.push('Limite de 20 serviços excedido; entradas excedentes ignoradas.');
  const selected = [...new Set(candidates)].slice(0, 20);
  services.push(...selected.map(service => redactText(service, redact)));
  if (!selected.length) {
    warnings.push('Lista de serviços pendente: nenhum serviço configurado.');
    return { services, observations, warnings };
  }

  for (const service of selected) {
    await checkStop();
    const item = { service: redactText(service, redact), status: null, journal: null };
    for (const [kind, program, args] of [
      ['status', '/usr/bin/systemctl', ['show', '--no-pager', '--property=Id,ActiveState,SubState,Result', service]],
      ['journal', '/usr/bin/journalctl', ['--no-pager', '--output=short-iso', '--since', '15 minutes ago', '--lines', '50', '--unit', service]],
    ]) {
      await checkStop();
      try {
        const result = await runProcess(program, args, { timeoutMs: 15_000, maxOutput: OUTPUT_LIMIT });
        const output = redactText(String(result?.output ?? ''), redact);
        const value = { code: result?.code ?? null, signal: result?.signal ?? null, timedOut: Boolean(result?.timedOut), output: output.slice(0, OUTPUT_LIMIT), truncated: Boolean(result?.truncated) || output.length > OUTPUT_LIMIT };
        item[kind] = value;
        if (value.code !== 0 || value.signal || value.timedOut) warnings.push(`${redactText(service, redact)}: falha ao coletar ${kind} (código ${value.code ?? 'indisponível'}${value.timedOut ? ', timeout' : ''}).`);
      } catch (error) {
        if (['EmergencyStop', 'SafetyError'].includes(error.name)) throw error;
        item[kind] = { error: redactText(error?.message ?? error, redact) };
        warnings.push(`${redactText(service, redact)}: erro ao coletar ${kind}: ${redactText(error?.message ?? error, redact)}`);
      }
    }
    observations.push(item);
  }
  return { services, observations, warnings };
}
