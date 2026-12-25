const POLICY_KEYS = new Set(['version', 'tools']);
const TOOL_NAMES = new Set(['list_files','read_file','write_file','replace_text','run_command','find_files','search_text','read_lines','preview_edit','project_info','check_syntax','run_tests','question','preview_patch','apply_patch','load_skill']);

export function validatePermissionPolicy(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype)
    throw new TypeError('Política de permissões inválida.');
  if (Object.keys(value).length !== 2 || Object.keys(value).some(key => !POLICY_KEYS.has(key)) || value.version !== 1)
    throw new TypeError('Política deve conter exclusivamente version: 1 e tools.');
  const entries = value.tools;
  if (!entries || typeof entries !== 'object' || Array.isArray(entries) || Object.getPrototypeOf(entries) !== Object.prototype)
    throw new TypeError('tools deve ser um objeto.');
  for (const [name, permission] of Object.entries(entries)) {
    if ((!TOOL_NAMES.has(name) && name !== '*') || (permission !== 'ask' && permission !== 'deny')) throw new TypeError('Permissão inválida: use somente nomes das 15 ferramentas ou * com ask/deny.');
  }
  return Object.freeze({ version: 1, tools: Object.freeze({ ...entries }) });
}

export function permissionFor(policy, name) {
  if (policy == null) return 'default';
  const valid = validatePermissionPolicy(policy);
  return Object.hasOwn(valid.tools, name) ? valid.tools[name] : Object.hasOwn(valid.tools, '*') ? valid.tools['*'] : 'default';
}

export async function loadPermissionPolicy({ tools, file }) {
  if (!tools || typeof tools.execute !== 'function' || typeof file !== 'string' || !file || file.includes('\0') || file.startsWith('/') || file.split(/[\\/]/).includes('..'))
    throw new TypeError('Arquivo de política deve estar dentro do projeto.');
  const result = await tools.execute('read_file', { path: file });
  const text = typeof result === 'string' ? result : result?.content;
  if (typeof text !== 'string') throw new TypeError('Conteúdo da política inválido.');
  let parsed;
  try { parsed = JSON.parse(text); } catch { throw new TypeError('JSON de permissões inválido; corrija o arquivo antes de continuar.'); }
  return validatePermissionPolicy(parsed);
}
