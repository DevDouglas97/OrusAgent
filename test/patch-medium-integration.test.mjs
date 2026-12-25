import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { completion, runTask } from '../src/agent.mjs';
import { createTools } from '../src/tools.mjs';

const implementation = `export function totalCart(items, { discountPercent = 0, shippingCents = 500, freeShippingAt = 10000 } = {}) {
  if (!Array.isArray(items)) throw new TypeError('items');
  for (const [name, value] of Object.entries({ discountPercent, shippingCents, freeShippingAt })) {
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(name);
  }
  if (discountPercent > 100) throw new RangeError('discountPercent');
  let subtotal = 0;
  for (const item of items) {
    if (!item || !Number.isSafeInteger(item.priceCents) || item.priceCents < 0 || !Number.isSafeInteger(item.quantity) || item.quantity < 1) throw new RangeError('item');
    subtotal += item.priceCents * item.quantity;
    if (!Number.isSafeInteger(subtotal)) throw new RangeError('overflow');
  }
  const discount = Number(BigInt(subtotal) * BigInt(discountPercent) / 100n);
  const discounted = subtotal - discount;
  const shipping = items.length === 0 || discounted >= freeShippingAt ? 0 : shippingCents;
  const total = discounted + shipping;
  if (!Number.isSafeInteger(total)) throw new RangeError('overflow');
  return { subtotal, discount, shipping, total };
}
`;
const projectTests = `import test from 'node:test';
import assert from 'node:assert/strict';
import { totalCart } from '../cart.mjs';
test('discount and shipping use integer cents', () => assert.deepEqual(totalCart([{priceCents: 1999, quantity: 3}], {discountPercent: 10}), {subtotal: 5997, discount: 599, shipping: 500, total: 5898}));
test('shipping threshold is after discount', () => {
  assert.equal(totalCart([{priceCents: 10000, quantity: 1}]).shipping, 0);
  assert.equal(totalCart([{priceCents: 10000, quantity: 1}], {discountPercent: 1}).shipping, 500);
});
test('empty cart costs zero', () => assert.equal(totalCart([]).total, 0));
test('invalid and overflow values are rejected', () => {
  for (const item of [{priceCents: -1, quantity: 1}, {priceCents: 1, quantity: 0}, {priceCents: 1.2, quantity: 1}, {priceCents: Number.MAX_SAFE_INTEGER, quantity: 2}]) assert.throws(() => totalCart([item]), RangeError);
  assert.throws(() => totalCart([], {discountPercent: 101}), RangeError);
});
test('inputs stay immutable', () => { const items = Object.freeze([Object.freeze({priceCents: 1, quantity: 1})]); assert.equal(totalCart(items).total, 501); });
`;
const body = '*** Update File: cart.mjs\n@@\n-export function totalCart() { return 0; }\n' + implementation.trimEnd().split('\n').map(line => `+${line}`).join('\n') + '\n'
  + '*** Add File: test/cart.test.mjs\n' + projectTests.trimEnd().split('\n').map(line => `+${line}`).join('\n') + '\n'
  + '*** Add File: README.md\n+# Carrinho\n+Valores em centavos inteiros; desconto arredondado para baixo.\n+Frete grátis usa o subtotal depois do desconto. Carrinho vazio custa zero.\n+Execute: node --test test/cart.test.mjs\n';
const patch = `*** Begin Patch\n${body}*** End Patch\n`;
const model = 'nvidia/nemotron-3-ultra-550b-a55b';
function wire(message, finish) {
  const frame = delta => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`;
  const end = `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finish }] })}\n\ndata: [DONE]\n\n`;
  if (!message.tool_calls) return frame({ role: 'assistant', content: message.content }) + end;
  const call = message.tool_calls[0], args = call.function.arguments, midpoint = Math.floor(args.length / 2);
  return frame({ role: 'assistant', content: null, tool_calls: [{ index: 0, id: call.id, type: 'function', function: { name: call.function.name, arguments: args.slice(0, midpoint) } }] })
    + frame({ tool_calls: [{ index: 0, function: { arguments: args.slice(midpoint) } }] }) + end;
}
const tool = (id, name, args) => ({ tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });

for (const field of ['patch', 'patch_bytes']) for (const terminalLf of [true, false]) test(`medium offline flow (${field}, LF final=${terminalLf}): selected model payload, fragmented SSE, three reviewed files, real project tests and undo/redo`, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-medium-local-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'test'));
  await fs.writeFile(path.join(root, 'cart.mjs'), 'export function totalCart() { return 0; }\n');
  let manual = 0, processApprovals = 0, requests = 0;
  const results = [];
  const actualTools = await createTools({ root, approvalMode: 'automatic',
    controlApprove: async detail => { manual++; assert.match(detail, /APLICAR PATCH|UNDO|REDO/); return true; },
    approve: async detail => { processApprovals++; assert.match(detail, /test\/cart.test.mjs/); return true; },
  });
  const tools = { definitions: actualTools.definitions, execute: async (name, args) => {
    const result = await actualTools.execute(name, args); results.push({ name, result }); return result;
  } };
  const result = await runTask({ prompt: 'Implemente carrinho com centavos inteiros, validação, desconto, frete após desconto, testes e documentação. Revise cada arquivo e execute testes.', tools, onText() {},
    request: messages => completion({ baseUrl: 'https://nim.example.invalid/v1', apiKey: 'synthetic-not-a-real-key', model, stream: true, messages, tools: tools.definitions,
      fetchImpl: async (_url, options) => {
        const payload = JSON.parse(options.body);
        assert.equal(payload.model, model); assert.equal(payload.stream, true); assert.equal(payload.tools.length, 15);
        requests++;
        const last = results.at(-1)?.result;
        let message, finish = 'tool_calls';
        if (requests === 1) message = tool('read', 'read_file', { path: 'cart.mjs' });
        else if (requests === 2) message = tool('preview', 'preview_patch', { [field]: terminalLf ? patch : patch.slice(0, -1) });
        else if (requests === 3) message = tool('apply-1', 'apply_patch', { preview_id: last.preview_id, path: 'cart.mjs' });
        else if (requests === 4) { assert.equal(last.complete, false); message = tool('apply-2', 'apply_patch', { preview_id: last.next_preview_id, path: 'test/cart.test.mjs' }); }
        else if (requests === 5) { assert.equal(last.complete, false); message = tool('apply-3', 'apply_patch', { preview_id: last.next_preview_id, path: 'README.md' }); }
        else if (requests === 6) { assert.equal(last.complete, true); message = tool('tests', 'run_tests', { paths: ['test/cart.test.mjs'] }); }
        else { assert.equal(last.ok, true); finish = 'stop'; message = { content: 'Três arquivos aplicados; cinco testes locais aprovados. Protocolo simulado, sem API real.' }; }
        return new Response(wire(message, finish), { headers: { 'content-type': 'text/event-stream' } });
      },
    }),
  });
  assert.equal(requests, 7); assert.equal(manual, 3); assert.equal(processApprovals, 1);
  assert.match(result.text, /sem API real/);
  const applied = results.filter(r => r.name === 'apply_patch').map(r => r.result);
  assert.deepEqual(applied.map(r => r.status), ['partially_applied', 'partially_applied', 'complete']);
  assert.equal(new Set(applied.map(r => r.plan_id)).size, 1);
  assert.match(results.at(-1).result.output, /(?:#|ℹ) pass 5/);
  assert.deepEqual(actualTools.historyStatus(), { undo: 3, redo: 0 });
  await actualTools.undo(); await assert.rejects(fs.access(path.join(root, 'README.md')));
  await actualTools.redo(); assert.match(await fs.readFile(path.join(root, 'README.md'), 'utf8'), /Carrinho/);
  assert.equal(manual, 5);
});
