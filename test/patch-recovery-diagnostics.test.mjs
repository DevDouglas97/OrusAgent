import test from 'node:test';
import assert from 'node:assert/strict';
import { applyFilePatch } from '../src/patch.mjs';

function update(hunks, path = 'private/example.txt') {
  return { operation: 'update', path, hunks };
}
const hunk = (oldText, replacement = 'changed') => [
  { kind: '-', text: oldText },
  { kind: '+', text: replacement },
];

for (const [name, before, hunks, expected] of [
  ['ausente', 'original\n', [hunk('not present')], /contexto exato não foi encontrado/],
  ['ambíguo', 'same\nmiddle\nsame\n', [hunk('same')], /ocorre mais de uma vez/],
  ['ordem/sobreposição', 'first\nsecond\nthird\n', [hunk('second'), hunk('first')], /fora de ordem ou se sobrepõem/],
]) {
  test(`recuperação de hunk ${name} fornece orientação fixa e segura`, () => {
    assert.throws(() => applyFilePatch(update(hunks), before), error => {
      assert.match(error.message, expected);
      assert.match(error.message, /read_file ou read_lines/);
      assert.match(error.message, /(?:não invente|sem inventar) números de linha/);
      assert.match(error.message, /(?:ajuste|ajustar) espaços/);
      assert.match(error.message, /Nenhum arquivo foi alterado/);
      assert.doesNotMatch(error.message, /private\/example\.txt|original|not present|same|first|second/);
      return true;
    });
  });
}

test('não aceita contexto quase correspondente nem normaliza espaços', () => {
  const before = '  exact  \n';
  assert.throws(() => applyFilePatch(update([hunk('exact')]), before), /contexto exato não foi encontrado/);
  assert.equal(before, '  exact  \n');
});

test('correspondência literal única continua aplicável', () => {
  assert.equal(applyFilePatch(update([hunk('before', 'after')]), 'before\n'), 'after\n');
});
