'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');
const key = upstream.PDFName.of;
const toRef = reference => native.PDFRef.of(reference.objectNumber, reference.generationNumber);

async function fixture(compressed) {
  const document = await upstream.PDFDocument.create({ updateMetadata: false });
  const page = document.addPage();
  const values = [
    upstream.PDFNumber.of(7.5), upstream.PDFBool.False, upstream.PDFNull,
    upstream.PDFName.of('A#2341'), upstream.PDFString.of('one\\n\\050two\\051\\\r\nend'),
    upstream.PDFHexString.of('aB C'), upstream.PDFString.of(''), upstream.PDFHexString.of(''),
    upstream.PDFString.of('caf\u00e9'),
  ];
  const references = values.map(value => document.context.register(value));
  const alias = document.context.register(references[4]);
  const generation = upstream.PDFRef.of(400, 3);
  document.context.assign(generation, upstream.PDFString.of('generation\\tthree'));
  page.node.set(key('PrivateLiteral'), values[4]);
  page.node.set(key('PrivateHex'), values[5]);
  page.node.set(key('PrivateScalar'), references[0]);
  return { bytes: await document.save({ useObjectStreams: compressed }), references, alias, generation };
}

function report(value) {
  return [value.constructor.name, value.toString(), typeof value.asBytes === 'function' ? Array.from(value.asBytes()) : typeof value.asNumber === 'function' ? value.asNumber() : typeof value.asBoolean === 'function' ? value.asBoolean() : undefined];
}

test('loaded classic/object-stream scalar refs expose their real classes, lexemes and stable identities', async () => {
  for (const compressed of [false, true]) {
    const input = await fixture(compressed);
    const source = await upstream.PDFDocument.load(input.bytes, { updateMetadata: false });
    const document = await native.PDFDocument.load(input.bytes, { updateMetadata: false });
    for (const reference of [...input.references, input.generation]) {
      const selected = toRef(reference);
      const actual = document.context.lookup(selected);
      const expected = source.context.lookup(reference);
      assert.deepEqual(report(actual), report(expected));
      assert.equal(document.context.lookup(selected, native[actual.constructor.name] ?? native.PDFNull), actual);
      assert.equal(document.context.lookup(selected), actual);
      assert.equal(document.context.getObjectRef(actual), selected);
    }
    assert.equal(document.context.lookup(toRef(input.alias)), toRef(input.references[4]));
    assert.equal(document.context.lookup(native.PDFRef.of(400, 0)), undefined);
    assert.equal(document.context.lookup(native.PDFRef.of(9999)), undefined);
    assert.equal(document.context.lookupMaybe(toRef(input.references[2]), native.PDFNumber), undefined);
    assert.equal(document.context.lookupMaybe(toRef(input.references[2]), native.PDFNull), native.PDFNull);
    assert.throws(() => document.context.lookup(toRef(input.references[4]), native.PDFHexString), native.UnexpectedObjectTypeError);
    assert.ok(document.context.lookup(document.getPage(0).ref) instanceof native.PDFPageLeaf);
  }
});

test('scalar reader caches survive unrelated graph edits and refresh after native replacement', async () => {
  const input = await fixture(false);
  const document = await native.PDFDocument.load(input.bytes, { updateMetadata: false });
  const reference = toRef(input.references[0]);
  const before = document.context.lookup(reference);
  document.setTitle('Unrelated metadata edit');
  assert.equal(document.context.lookup(reference), before);
  document._native.syncContextObjects([{ reference: { id: reference.objectNumber, generation: reference.generationNumber }, data: Buffer.from('9') }]);
  const changed = document.context.lookup(reference);
  assert.notEqual(changed, before);
  assert.equal(changed.asNumber(), 9);
  assert.equal(before.asNumber(), 7.5);
  assert.equal(document.context.getObjectRef(before), undefined);
  assert.equal(document.context.getObjectRef(changed), reference);
});

test('native save/reload and page copying preserve literal/hex classes and raw payloads', async () => {
  mkdirSync('test-output', { recursive: true });
  for (const compressed of [false, true]) {
    const input = await fixture(compressed);
    const document = await native.PDFDocument.load(input.bytes, { updateMetadata: false });
    const before = input.references.map(reference => report(document.context.lookup(toRef(reference))));
    const bytes = await document.save();
    writeFileSync(`test-output/context-scalars-${compressed}-native.pdf`, bytes);
    writeFileSync(`test-output/context-scalars-${compressed}.json`, JSON.stringify(input.references.map(reference => [reference.objectNumber, reference.generationNumber])));
    const parsed = await upstream.PDFDocument.load(bytes, { updateMetadata: false });
    assert.deepEqual(input.references.map(reference => report(parsed.context.lookup(reference))), before);
    const reopened = await native.PDFDocument.load(bytes, { updateMetadata: false });
    assert.deepEqual(input.references.map(reference => report(reopened.context.lookup(toRef(reference)))), before);
    const destination = await native.PDFDocument.create({ updateMetadata: false });
    const [page] = await destination.copyPages(document, [0]);
    destination.addPage(page);
    const copied = await upstream.PDFDocument.load(await destination.save(), { updateMetadata: false });
    assert.equal(copied.getPage(0).node.lookup(key('PrivateLiteral'), upstream.PDFString).asString(), before[4][1].slice(1, -1));
    assert.equal(copied.getPage(0).node.lookup(key('PrivateHex'), upstream.PDFHexString).asString(), 'aB C');
  }
});

test('hex wrapper decoding follows source pairs rather than silently stripping whitespace', () => {
  for (const text of ['', 'ABC', 'aB C', '0a\n1F', 'ZZ', '12\0FF', 'abcdef']) {
    const actual = native.PDFHexString.of(text);
    const expected = upstream.PDFHexString.of(text);
    assert.equal(actual.asString(), expected.asString());
    assert.deepEqual(actual.asBytes(), expected.asBytes());
  }
});

test('loaded scalar assign/delete/reassign preserves context identity and saved references', async () => {
  mkdirSync('test-output', { recursive: true });
  for (const compressed of [false, true]) {
    const input = await fixture(compressed);
    const reports = [];
    for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
      const document = await implementation.PDFDocument.load(input.bytes, { updateMetadata: false });
      const context = document.context;
      const refs = input.references.map(reference => implementation.PDFRef.of(reference.objectNumber, reference.generationNumber));
      const before = context.lookup(refs[0]);
      const replacement = implementation.PDFNumber.of(123.25);
      context.assign(refs[0], replacement);
      assert.equal(context.lookup(refs[0]), replacement);
      assert.equal(context.getObjectRef(before), undefined);
      assert.equal(context.getObjectRef(replacement), refs[0]);
      assert.equal(context.delete(refs[5]), true);
      assert.equal(context.delete(refs[5]), false);
      assert.equal(context.lookup(refs[5]), undefined);
      const nullValue = context.lookup(refs[2]);
      assert.equal(context.delete(refs[2]), true);
      assert.equal(context.getObjectRef(nullValue), undefined);
      context.assign(refs[4], implementation.PDFString.of('changed\\n\\050value\\051'));
      context.assign(refs[6], implementation.PDFString.of('temporary'));
      assert.equal(context.delete(refs[6]), true);
      const generation = implementation.PDFRef.of(input.generation.objectNumber, input.generation.generationNumber);
      assert.equal(context.delete(generation), true);
      const generated = implementation.PDFHexString.fromText('replacement generation');
      context.assign(generation, generated);
      assert.equal(context.lookup(generation), generated);
      const states = [];
      for (let round = 0; round < 2; round++) {
        const bytes = await document.save({ useObjectStreams: false });
        writeFileSync(`test-output/context-scalar-edits-${compressed}-${label}.pdf`, bytes);
        const parsed = await upstream.PDFDocument.load(bytes, { updateMetadata: false });
        states.push([...input.references, input.generation, input.alias].map(reference => {
          const value = parsed.context.lookup(reference);
          return value === undefined ? null : report(value);
        }));
        assert.equal(parsed.getPage(0).node.lookup(key('PrivateScalar'), upstream.PDFNumber).asNumber(), 123.25);
        if (round === 0) {
          const revived = implementation.PDFString.of('revived');
          context.assign(refs[5], revived);
          assert.equal(context.lookup(refs[5]), revived);
          assert.equal(context.delete(generation), true);
        }
      }
      reports.push(states);
    }
    assert.deepEqual(reports[1], reports[0]);
  }
});

test('a loaded scalar can become a live owned collection without losing its original reference', async () => {
  const input = await fixture(true);
  const document = await native.PDFDocument.load(input.bytes, { updateMetadata: false });
  const reference = toRef(input.references[0]);
  const replacement = document.context.obj({ Values: [1, true], Label: native.PDFString.of('owned') });
  document.context.assign(reference, replacement);
  assert.equal(document.context.lookup(reference, native.PDFDict), replacement);
  await document.save();
  replacement.lookup(native.PDFName.of('Values'), native.PDFArray).push(native.PDFNumber.of(3));
  const bytes = await document.save();
  const parsed = await upstream.PDFDocument.load(bytes, { updateMetadata: false });
  const saved = parsed.getPage(0).node.lookup(key('PrivateScalar'), upstream.PDFDict);
  assert.equal(saved.lookup(key('Values'), upstream.PDFArray).size(), 3);
  assert.equal(saved.lookup(key('Label'), upstream.PDFString).asString(), 'owned');
  assert.equal(document.context.delete(reference), true);
  const deleted = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
  assert.equal(deleted.context.lookup(input.references[0]), undefined);
});

test('failed loaded-scalar replacement batches leave native bodies and deletions intact for retry', async () => {
  const input = await fixture(false);
  const document = await native.PDFDocument.load(input.bytes, { updateMetadata: false });
  const original = document._native.save();
  const replaced = toRef(input.references[0]);
  const removed = toRef(input.references[4]);
  class Invalid extends native.PDFObject {
    sizeInBytes() { return 5; }
    copyBytesInto(buffer, offset) { buffer.set(Buffer.from('[bad!'), offset); return 5; }
  }
  document.context.assign(replaced, new Invalid());
  assert.equal(document.context.delete(removed), true);
  await assert.rejects(document.save());
  assert.deepEqual(document._native.save(), original);
  assert.equal(document.context.lookup(removed), undefined);
  document.context.assign(replaced, native.PDFNumber.of(88));
  const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
  assert.equal(parsed.context.lookup(input.references[0]).asNumber(), 88);
  assert.equal(parsed.context.lookup(input.references[4]), undefined);
});

// PDFNumber writes numbers as pdf-lib does from 1e-6 up (most without the
// engine); below that, as exact decimals (pdf-lib's text is lossy there).
test('PDFNumber text matches pdf-lib from 1e-6 up and round-trips below', () => {
  const upstreamLib = require('pdf-lib');
  const values = [0, -0, 1, -1, 0.5, 595.22, 0.1 + 0.2, 1e-6, 1.5e-6, 9.99e-7, 5e-7, 1e-12, 123456789.123, 1e20, 9.99e20, 1e21, 1.5e21, -2.5e22, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER, 2 ** 60];
  let seed = 7;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let index = 0; index < 2000; index++) values.push((random() - 0.5) * 10 ** Math.floor(random() * 32 - 10));
  const ours = require('..');
  for (const value of values) {
    const text = ours.PDFNumber.of(value).toString();
    if (value === 0 || Math.abs(value) >= 1e-6) assert.equal(text, upstreamLib.PDFNumber.of(value).toString(), String(value));
    else assert.equal(Number(text), value, String(value));
  }
});
