// Verificação estática simples de CSS e HTML. Não executa nada e não substitui um validador completo:
// pega o que mais quebra páginas editadas por IA (chaves, aspas, comentários e tags sem fechar).
const MAX_MESSAGES = 20;
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const OPTIONAL_END = new Set(['p', 'li', 'dt', 'dd', 'tr', 'td', 'th', 'thead', 'tbody', 'tfoot', 'option', 'optgroup', 'colgroup', 'rt', 'rp', 'html', 'head', 'body']);
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title']);

const lineAt = (text, index) => text.slice(0, index).split('\n').length;

export function checkCss(text, lineOffset = 0) {
  const errors = [], warnings = [];
  const add = (list, index, message) => { if (list.length < MAX_MESSAGES) list.push({ line: lineAt(text, index) + lineOffset, message }); };
  const stack = [];
  let paren = [];
  let leafStart = -1, leafHasChild = false;
  const checkLeaf = (start, end) => {
    // Remove strings e conteúdo de parênteses (url(data:...), calc(...)) antes de inspecionar declarações.
    let body = text.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '));
    body = body.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, m => '"' + ' '.repeat(Math.max(0, m.length - 2)) + '"');
    let depth = 0, clean = '';
    for (const ch of body) {
      if (ch === '(') { depth++; clean += ch; }
      else if (ch === ')') { depth = Math.max(0, depth - 1); clean += ch; }
      else clean += depth > 0 && ch !== '\n' ? ' ' : ch;
    }
    let offset = 0;
    for (const part of clean.split(';')) {
      const trimmed = part.trim();
      const at = start + offset + (part.length - part.trimStart().length);
      offset += part.length + 1;
      if (!trimmed) continue;
      if (!trimmed.includes(':')) { add(warnings, at, `declaração sem ":" (${trimmed.slice(0, 40)}); falta ";" ou ":"?`); continue; }
      const next = /\n[ \t]*(-{0,2}[A-Za-z][A-Za-z0-9-]*)[ \t]*:(?!:)/.exec(trimmed);
      if (next) add(errors, at + next.index + 1, `falta ";" antes de "${next[1]}:"; duas declarações juntas`);
    }
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) { add(errors, i, 'comentário /* aberto e nunca fechado'); break; }
      i = end + 2; continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1, closed = false;
      while (j < text.length) {
        if (text[j] === '\\') { j += 2; continue; }
        if (text[j] === ch) { closed = true; break; }
        if (text[j] === '\n') break;
        j++;
      }
      if (!closed) { add(errors, i, `texto entre aspas (${ch}) sem fechar na mesma linha`); i = text.indexOf('\n', i) < 0 ? text.length : text.indexOf('\n', i); continue; }
      i = j + 1; continue;
    }
    if (ch === '(') paren.push(i);
    else if (ch === ')') { if (!paren.length) add(errors, i, 'parêntese ")" sem abertura'); else paren.pop(); }
    else if (ch === '{') {
      stack.push(i); leafStart = i + 1; leafHasChild = false;
    } else if (ch === '}') {
      if (!stack.length) add(errors, i, 'chave "}" sobrando, sem "{" correspondente');
      else {
        stack.pop();
        if (leafStart >= 0 && !leafHasChild) checkLeaf(leafStart, i);
        leafStart = -1;
        // O bloco pai passa a ter filho; não é folha.
        leafHasChild = true;
      }
    }
    i++;
  }
  for (const index of stack) add(errors, index, 'chave "{" aberta e nunca fechada');
  for (const index of paren) add(errors, index, 'parêntese "(" aberto e nunca fechado');
  return { ok: errors.length === 0, errors, warnings };
}

export function checkHtml(text) {
  const errors = [], warnings = [];
  const add = (list, index, message) => { if (list.length < MAX_MESSAGES) list.push({ line: lineAt(text, index), message }); };
  const stack = [];
  const ids = new Map();
  let i = 0, sawHtml = false, sawDoctype = false;
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt < 0) break;
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      if (end < 0) { add(errors, lt, 'comentário <!-- aberto e nunca fechado'); break; }
      i = end + 3; continue;
    }
    if (/^<!doctype/i.test(text.slice(lt, lt + 10))) { sawDoctype = true; i = text.indexOf('>', lt) + 1 || text.length; continue; }
    const next = text[lt + 1];
    if (!next || !/[A-Za-z/]/.test(next)) { i = lt + 1; continue; }
    const closing = next === '/';
    const nameMatch = /^<\/?([A-Za-z][A-Za-z0-9-]*)/.exec(text.slice(lt, lt + 80));
    if (!nameMatch) { add(errors, lt, 'tag HTML malformada'); i = lt + 2; continue; }
    const name = nameMatch[1].toLowerCase();
    // Procura o ">" que fecha a tag, respeitando aspas nos atributos.
    let j = lt + nameMatch[0].length, quote = null, end = -1;
    while (j < text.length) {
      const c = text[j];
      if (quote) { if (c === quote) quote = null; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') { end = j; break; }
      else if (c === '<' && /[A-Za-z/!]/.test(text[j + 1] ?? '')) break;
      j++;
    }
    if (end < 0) { add(errors, lt, quote ? `tag <${name}> com aspas (${quote}) sem fechar` : `tag <${name}> não termina com ">"`); i = j > lt ? j : lt + 1; continue; }
    const tagText = text.slice(lt, end + 1);
    if (name === 'html' && !closing) sawHtml = true;
    if (closing) {
      const at = stack.map(s => s.name).lastIndexOf(name);
      if (at < 0) add(errors, lt, `</${name}> sem abertura correspondente`);
      else {
        while (stack.length - 1 > at) {
          const open = stack.pop();
          if (!OPTIONAL_END.has(open.name)) add(errors, open.index, `<${open.name}> aberta aqui não foi fechada antes de </${name}>`);
        }
        stack.pop();
      }
      i = end + 1; continue;
    }
    const idMatch = /\sid\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tagText);
    const id = idMatch && (idMatch[1] ?? idMatch[2] ?? idMatch[3]);
    if (id) { if (ids.has(id)) add(warnings, lt, `id "${id}" repetido (primeira vez na linha ${ids.get(id)})`); else ids.set(id, lineAt(text, lt)); }
    const selfClosing = /\/\s*>$/.test(tagText);
    if (RAW_TEXT.has(name) && !selfClosing) {
      const closeAt = text.toLowerCase().indexOf(`</${name}`, end + 1);
      if (closeAt < 0) { add(errors, lt, `<${name}> aberta e nunca fechada`); break; }
      if (name === 'style') {
        const css = checkCss(text.slice(end + 1, closeAt), lineAt(text, end + 1) - 1);
        for (const e of css.errors) if (errors.length < MAX_MESSAGES) errors.push({ line: e.line, message: `CSS em <style>: ${e.message}` });
        for (const w of css.warnings) if (warnings.length < MAX_MESSAGES) warnings.push({ line: w.line, message: `CSS em <style>: ${w.message}` });
      }
      const closeEnd = text.indexOf('>', closeAt);
      i = closeEnd < 0 ? text.length : closeEnd + 1; continue;
    }
    if (!VOID.has(name) && !selfClosing) {
      // <p>, <li> etc. se fecham sozinhos quando aparece um irmão do mesmo tipo.
      if (['li', 'p', 'dt', 'dd', 'tr', 'td', 'th', 'option'].includes(name) && stack.at(-1)?.name === name) stack.pop();
      stack.push({ name, index: lt });
    }
    i = end + 1;
  }
  for (const open of stack) if (!OPTIONAL_END.has(open.name)) add(errors, open.index, `<${open.name}> aberta aqui e nunca fechada`);
  if (sawHtml && !sawDoctype) add(warnings, 0, 'falta <!DOCTYPE html> no início');
  return { ok: errors.length === 0, errors, warnings };
}

export function formatWebCheck(result) {
  const lines = [...result.errors.map(e => `linha ${e.line}: erro: ${e.message}`), ...result.warnings.map(w => `linha ${w.line}: aviso: ${w.message}`)];
  return lines.join('\n') || 'Nenhum problema estrutural encontrado.';
}
