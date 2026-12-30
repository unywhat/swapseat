const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const { newCode, parseCode, room } = require('../src/code');
const { KEYS } = require('../src/ui/keys');

const load = Module._load;
Module._load = (name, ...rest) => (name === 'electron' ? { app: { isPackaged: false } } : load(name, ...rest));
const { toLine } = require('../src/input');

test('codes survive sloppy typing', () => {
  const code = newCode();
  assert.match(code, /^([0-9A-Z]{4}-){3}[0-9A-Z]{4}$/);
  assert.strictEqual(parseCode(` ${code.toLowerCase().replace(/-/g, ' ')} `), code.replace(/-/g, ''));
  assert.strictEqual(parseCode('OIL0-0000-0000-0000'), '0110000000000000');
  for (const bad of ['', 'ABCD', 'UUUU-0000-0000-0000', `${code}0`]) assert.strictEqual(parseCode(bad), null);
});

test('messages open only with the same code, unchanged', () => {
  const a = newCode();
  const sealed = room(a).seal({ t: 'hello' });
  assert.deepStrictEqual(room(a).open(sealed), { t: 'hello' });
  assert.strictEqual(room(newCode()).open(sealed), null);
  const changed = Buffer.from(sealed);
  changed[changed.length - 1] ^= 1;
  assert.strictEqual(room(a).open(changed), null);
  assert.strictEqual(room(a).open(Buffer.alloc(5)), null);
});

test('only well-formed input reaches the helper', () => {
  assert.strictEqual(toLine(['m', 1.4, 2]), 'm 1 2');
  assert.strictEqual(toLine(['r']), 'r');
  for (const bad of [null, 'm 1 2', ['m', '1\nk 1 1', 2], ['x', 1, 2], ['m', NaN, 1], ['m\nr', 1, 1], ['k', 1]]) {
    assert.strictEqual(toLine(bad), null);
  }
});

test('key codes are unique', () => {
  assert.strictEqual(new Set(Object.values(KEYS)).size, Object.keys(KEYS).length);
});
