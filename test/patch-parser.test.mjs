import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePatch, applyFilePatch, renderPatchPreview } from '../src/patch.mjs';

const patch = body => `*** Begin Patch\n${body}*** End Patch\n`;

test('parses additions and updates, preserving operation metadata', () => {
  assert.deepEqual(parsePatch(patch('*** Add File: a.txt\n+hello\n*** Update File: b.txt\n@@\n old\n-x\n+y\n')), [
    { path: 'a.txt', operation: 'add', content: 'hello\n' },
    { path: 'b.txt', operation: 'update', hunks: [[{ kind: ' ', text: 'old' }, { kind: '-', text: 'x' }, { kind: '+', text: 'y' }]] },
  ]);
});

test('rejects traversal, duplicates, unsupported directives and malformed or empty hunks', () => {
  for (const input of [
    patch('*** Add File: ../secret\n+x\n'),
    patch('*** Add File: a\n+x\n*** Add File: a\n+y\n'),
    patch('*** Delete File: a\n'),
    patch('*** Update File: a\n@@ -1 +1 @@\n-x\n+y\n'),
    patch('*** Update File: a\n@@\n'),
    patch('*** Update File: a\n@@\n x\n'),
  ]) assert.throws(() => parsePatch(input));
});

test('rejects ambiguous context and enforces ordered, nonoverlapping hunks', () => {
  const entry = parsePatch(patch('*** Update File: a\n@@\n-x\n+y\n'))[0];
  assert.throws(() => applyFilePatch(entry, 'x\nx\n'), /Ambiguous/);
  const two = parsePatch(patch('*** Update File: a\n@@\n-a\n+A\n@@\n-b\n+B\n'))[0];
  assert.equal(applyFilePatch(two, 'a\nb\n'), 'A\nB\n');
  assert.throws(() => applyFilePatch(two, 'b\na\n'));
});

test('applies exact changes preserving terminal LF status; additions always end in LF', () => {
  const update = parsePatch(patch('*** Update File: f\n@@\n-old\n+new\n'))[0];
  assert.equal(applyFilePatch(update, 'old'), 'new');
  assert.equal(applyFilePatch(update, 'old\n'), 'new\n');
  const add = parsePatch(patch('*** Add File: f\n+new\n'))[0];
  assert.equal(applyFilePatch(add, null), 'new\n');
  assert.throws(() => applyFilePatch(add, 'exists'));
  assert.throws(() => applyFilePatch(update, 'old\r\n'));
});

test('rejects terminal control characters and malformed unicode; preview is complete and marks missing LF', () => {
  assert.throws(() => parsePatch(patch('*** Add File: f\n+bad\u001b[31m\n')));
  assert.throws(() => parsePatch(patch('*** Add File: f\n+\ud800\n')));
  const preview = renderPatchPreview([{ path: 'f', operation: 'update', before: 'old', after: 'new' }]);
  assert.match(preview, /--- f/);
  assert.match(preview, /old\n\\ No newline at end of file/);
  assert.match(preview, /new\n\\ No newline at end of file/);
});
