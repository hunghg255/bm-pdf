'use strict';
// The low-level API's Flate encoder reproduces zlib 1.2.8 at level 6 byte for
// byte; pako (pdf-lib's encoder, a port of the same zlib) is the reference.
const test = require('node:test');
const assert = require('node:assert/strict');
const pako = require(require.resolve('pako', { paths: [require.resolve('pdf-lib')] }));
const binding = require('../lib/native/binding');

function random(seed) {
  let x = seed >>> 0 || 1;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x; };
}

function inputs() {
  const cases = [new Uint8Array(0), Uint8Array.of(1), Uint8Array.of(7, 7, 7), new TextEncoder().encode('Hello World! '.repeat(9))];
  const words = ['BT', 'ET', '/F1', '12', 'Tf', '0', 'g', 'q', 'Q', 're', 'f', '100.5', 'm', 'l', 'S', 'cm', '\n'];
  for (const size of [100, 5000, 40000, 70000, 200000]) {
    const next = random(size);
    cases.push(Uint8Array.from({ length: size }, () => next() & 255));
    cases.push(Uint8Array.from({ length: size }, () => next() % 4));
    let text = '';
    while (text.length < size) text += `${words[next() % words.length]} `;
    cases.push(new TextEncoder().encode(text));
  }
  cases.push(new Uint8Array(300000));
  return cases;
}

test('zlib-compatible deflate matches pako byte for byte', () => {
  for (const input of inputs()) {
    assert.deepEqual(Buffer.from(binding.deflateZlibCompatible(input)), Buffer.from(pako.deflate(input)), `input of ${input.length} bytes`);
  }
});

test('the lazily exported low-level names are exactly what lowlevel/ provides', () => {
  const names = require('../lib/lowlevel/names.js');
  const own = require('../lib/lowlevel/index.js');
  const api = require('..');
  for (const name of names) assert.ok(name in own || name in api, name);
  const internal = ['BorderStyle', 'flagMethods', 'ByteStream', 'BaseParser', 'deriveFontFlags', 'JavaScriptEmbedder'];
  assert.deepEqual(Object.keys(own).filter(name => !names.includes(name) && !internal.includes(name)), []);
});
