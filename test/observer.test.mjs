import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { collectObservation } from '../src/observer.mjs';

async function fixture(content) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orus-observer-'));
  if (content !== undefined) await fs.writeFile(path.join(root, 'servicos.txt'), content);
  return { root, cleanup: () => fs.rm(root, { recursive: true, force: true }) };
}
const mock = (calls = []) => async (program, args, opts) => {
  calls.push({ program, args, opts });
  return { code: 0, signal: null, timedOut: false, output: 'ActiveState=active\n', truncated: false };
};

test('accepts only allowlisted services and invokes fixed read-only commands', async () => {
  const f = await fixture('# services\nsshd.service\n'); const calls = [];
  try {
    const result = await collectObservation({ root: f.root, runProcess: mock(calls) });
    assert.deepEqual(result.services, ['sshd.service']);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], { program: '/usr/bin/systemctl', args: ['show', '--no-pager', '--property=Id,ActiveState,SubState,Result', 'sshd.service'], opts: { timeoutMs: 15000, maxOutput: 12000 } });
    assert.equal(calls[1].program, '/usr/bin/journalctl');
  } finally { await f.cleanup(); }
});

test('rejects malicious options, shell injection, paths, wildcards and empty templates', async () => {
  const f = await fixture('-x.service\nfoo;touch /tmp/pwn.service\n/etc/sshd.service\n*.service\nfoo@.service\n'); let calls = 0;
  try {
    const result = await collectObservation({ root: f.root, runProcess: async () => { calls++; } });
    assert.equal(calls, 0); assert.equal(result.observations.length, 0); assert.ok(result.warnings.length >= 5);
  } finally { await f.cleanup(); }
});

test('enforces byte limit and service count; ignores placeholders', async () => {
  const f = await fixture(Array.from({ length: 22 }, (_, i) => `svc${i}.service`).join('\n') + '\nTODO.service\n'); let calls = 0;
  try {
    const result = await collectObservation({ root: f.root, runProcess: async () => { calls++; return { code: 0, output: '' }; } });
    assert.equal(result.services.length, 20); assert.equal(calls, 40);
    assert.ok(result.warnings.some(w => w.includes('Limite de 20')));
  } finally { await f.cleanup(); }
  const big = await fixture('a'.repeat(16 * 1024 + 1));
  try { const result = await collectObservation({ root: big.root, runProcess: mock() }); assert.equal(result.observations.length, 0); assert.ok(result.warnings.length); }
  finally { await big.cleanup(); }
});

test('rejects symlink and hard-linked list files; missing and pending list warn', async () => {
  const f = await fixture();
  try {
    const target = path.join(f.root, 'target'); await fs.writeFile(target, 'sshd.service\n');
    await fs.symlink(target, path.join(f.root, 'servicos.txt'));
    assert.match((await collectObservation({ root: f.root, runProcess: mock() })).warnings.join(' '), /links/);
    await fs.unlink(path.join(f.root, 'servicos.txt')); await fs.link(target, path.join(f.root, 'servicos.txt'));
    assert.match((await collectObservation({ root: f.root, runProcess: mock() })).warnings.join(' '), /links/);
  } finally { await f.cleanup(); }
  const missing = await fixture();
  try { assert.match((await collectObservation({ root: missing.root, runProcess: mock() })).warnings.join(' '), /pendente/); }
  finally { await missing.cleanup(); }
  const pending = await fixture('# TODO.service\n');
  try { assert.match((await collectObservation({ root: pending.root, runProcess: mock() })).warnings.join(' '), /pendente/); }
  finally { await pending.cleanup(); }
});

test('reports process failures and redacts output; propagates emergency stop', async () => {
  const f = await fixture('sshd.service\n'); let n = 0;
  try {
    const result = await collectObservation({ root: f.root, redact: x => x.replaceAll('secret', '[redacted]'), runProcess: async () => { n++; if (n === 1) return { code: 1, output: 'secret permission denied' }; throw new Error('secret failure'); } });
    assert.match(result.observations[0].status.output, /\[redacted\]/);
    assert.match(result.observations[0].journal.error, /\[redacted\]/);
    assert.equal(result.warnings.length, 2);
    await assert.rejects(collectObservation({ root: f.root, runProcess: mock(), checkStop: async () => { throw new Error('emergency stop'); } }), /emergency stop/);
  } finally { await f.cleanup(); }
});
