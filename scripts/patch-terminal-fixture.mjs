// Fixture de validação: não faz chamadas de rede nem lê credenciais.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createTools } from '../src/tools.mjs';
import { createTui } from '../src/tui.mjs';
const root = process.argv[2];
const field = process.argv[3] === 'patch_bytes' ? 'patch_bytes' : 'patch';
const ui = createTui({ project: root, model: 'OFFLINE / sem API', mode: 'PATCH MANUAL / auto não autoriza', onInterrupt: () => {} });
const tools = await createTools({ root, approvalMode: 'automatic', approve: async () => { throw new Error('automatic approval forbidden'); }, onPatchPreview: detail => ui.write('tool', detail), controlApprove: async detail => {
  ui.write('approval', detail);
  return (await ui.question('APROVAR_PATCH: digite sim')).trim().toLowerCase() === 'sim';
} });
let result;
try {
  ui.start();
  const patchText = '*** Begin Patch\n*** Update File: a.txt\n@@\n-old\n+new\n*** Update File: b.txt\n@@\n-other\n+changed\n*** End Patch\n';
  const preview = await tools.execute('preview_patch', { [field]: process.argv[4] === 'no-final-lf' ? patchText.slice(0, -1) : patchText });
  result = await tools.execute('apply_patch', { preview_id: preview.preview_id, path: 'a.txt' });
} catch (e) { result = { error: e.message, code: e.code }; }
finally { ui.close(); }
console.log('PATCH_RESULT=' + JSON.stringify({ result, history: tools.historyStatus(), a: await fs.readFile(path.join(root, 'a.txt'), 'utf8'), b: await fs.readFile(path.join(root, 'b.txt'), 'utf8') }));
