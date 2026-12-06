'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');
const oracleRef = reference => upstream.PDFRef.of(reference.objectNumber, reference.generationNumber);

test('standalone context refs, identity, enumeration and deletes match upstream lifecycle', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    assert.equal(context.largestObjectNumber, 0);
    const shared = implementation.PDFString.of('shared');
    const first = context.register(shared);
    const unused = context.nextRef();
    assert.equal(context.lookup(unused), undefined);
    const high = implementation.PDFRef.of(77, 3);
    context.assign(high, shared);
    assert.equal(context.largestObjectNumber, 77);
    assert.equal(context.getObjectRef(shared), first);
    const next = context.register(implementation.PDFBool.True);
    assert.equal(next.objectNumber, 78);
    assert.equal(context.lookup(high), shared);
    assert.equal(context.delete(first), true);
    assert.equal(context.delete(first), false);
    assert.equal(context.getObjectRef(shared), high);
    assert.equal(context.getObjectRef(implementation.PDFString.of('shared')), undefined);
    const nullRef = context.register(implementation.PDFNull);
    assert.equal(context.getObjectRef(implementation.PDFNull), nullRef);
    context.assign(implementation.PDFRef.of(7), implementation.PDFNumber.of(9));
    const entries = context.enumerateIndirectObjects();
    reports.push([context.largestObjectNumber, entries.map(([reference, value]) => [reference.toString(), value.toString()])]);
    entries.pop();
    assert.equal(context.enumerateIndirectObjects().length, 4);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('real context literal conversion enables collection lookup, rectangles, scaling and unique keys', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    const rectangle = context.obj([10, 20, 40, 80]);
    assert.deepEqual(rectangle.asRectangle(), { x: 10, y: 20, width: 30, height: 60 });
    rectangle.scalePDFNumbers(2, 3);
    const value = implementation.PDFString.of('literal');
    const reference = context.register(value);
    let reads = 0;
    const literal = { Name: 'Value', Array: [true, false, null, undefined, reference], Skip: undefined, Text: value, Rectangle: rectangle };
    Object.defineProperty(literal, 'Getter', { enumerable: true, get() { reads++; return 3; } });
    const dictionary = context.obj(literal);
    assert.equal(reads, 1);
    assert.equal(dictionary.context, context);
    assert.equal(dictionary.get(implementation.PDFName.of('Text')), value);
    const array = dictionary.lookup(implementation.PDFName.of('Array'), implementation.PDFArray);
    assert.equal(array.context, context);
    assert.equal(array.lookup(4, implementation.PDFString), value);
    assert.equal(dictionary.has(implementation.PDFName.of('Skip')), false);
    assert.equal(context.obj(rectangle), rectangle);
    reports.push([dictionary.toString(), Array.from({ length: 5 }, () => dictionary.uniqueKey('Key').toString())]);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('context lookup is one-hop, typed/null-aware and reports matching type error messages', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    const value = implementation.PDFString.of('value');
    const reference = context.register(value);
    const alias = context.register(reference);
    assert.equal(context.lookup(alias), reference);
    assert.equal(context.lookup(reference), value);
    assert.equal(context.lookup(value), value);
    assert.equal(context.lookupMaybe(implementation.PDFRef.of(999), implementation.PDFNumber), undefined);
    assert.equal(context.lookupMaybe(implementation.PDFNull, implementation.PDFNumber), undefined);
    assert.equal(context.lookupMaybe(implementation.PDFNull, implementation.PDFNull), implementation.PDFNull);
    assert.equal(context.lookup(reference, implementation.PDFHexString, implementation.PDFString), value);
    const messages = [];
    for (const action of [() => context.lookup(reference, implementation.PDFNumber), () => context.lookup(undefined, implementation.PDFArray), () => context.lookupMaybe(value), () => context.lookup(implementation.PDFNull, implementation.PDFNumber)]) {
      assert.throws(action, failure => { messages.push(failure.message); return failure instanceof Error && (implementation === upstream || failure instanceof native.UnexpectedObjectTypeError); });
    }
    reports.push(messages);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('document context objects share native allocation and remain live across mutations and saves', async () => {
  mkdirSync('test-output', { recursive: true });
  const reports = [];
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    const page = document.addPage();
    const context = document.context;
    const shared = context.obj({ Type: 'UserObject', Value: 1, Target: page.ref, List: [1, 2] });
    const first = context.register(shared);
    const second = context.register(shared);
    const unregistered = context.nextRef();
    const font = document.embedStandardFont('Helvetica');
    assert.notEqual(font.ref, first);
    assert.notEqual(font.ref, second);
    assert.notEqual(font.ref, unregistered);
    assert.equal(context.getObjectRef(shared), first);
    assert.equal(context.lookup(first), context.lookup(second));
    const snapshots = [];
    for (const value of [1, 2, 3]) {
      shared.set(implementation.PDFName.of('Value'), implementation.PDFNumber.of(value));
      shared.lookup(implementation.PDFName.of('List'), implementation.PDFArray).push(implementation.PDFNumber.of(value));
      const bytes = await document.save();
      const parsed = await upstream.PDFDocument.load(bytes, { updateMetadata: false });
      const dictionary = parsed.context.lookup(oracleRef(first));
      const other = parsed.context.lookup(oracleRef(second));
      assert.equal(dictionary.toString(), other.toString());
      assert.equal(dictionary.get(upstream.PDFName.of('Target')), parsed.getPage(0).ref);
      assert.equal(parsed.context.lookup(oracleRef(unregistered)), undefined);
      snapshots.push([dictionary.lookup(upstream.PDFName.of('Value')).asNumber(), dictionary.lookup(upstream.PDFName.of('List')).asArray().map(number => number.asNumber())]);
      writeFileSync(`test-output/context-objects-${label}.pdf`, bytes);
      writeFileSync(`test-output/context-objects-${label}.json`, JSON.stringify([first, second, unregistered].map(reference => [reference.objectNumber, reference.generationNumber])));
    }
    assert.equal(context.delete(first), true);
    assert.equal(context.lookup(first), undefined);
    assert.equal(context.getObjectRef(shared), second);
    const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
    assert.equal(parsed.context.lookup(oracleRef(first)), undefined);
    assert.ok(parsed.context.lookup(oracleRef(second)) instanceof upstream.PDFDict);
    context.assign(first, context.obj({ Restored: true }));
    const restored = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
    assert.equal(restored.context.lookup(oracleRef(first)).lookup(upstream.PDFName.of('Restored')).asBoolean(), true);
    context.delete(first);
    const replacement = implementation.PDFRef.of(first.objectNumber, 3);
    context.assign(replacement, context.obj({ Generation: 3 }));
    const regenerated = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
    assert.equal(regenerated.context.lookup(oracleRef(first)), undefined);
    assert.equal(regenerated.context.lookup(oracleRef(replacement)).lookup(upstream.PDFName.of('Generation')).asNumber(), 3);
    reports.push(snapshots);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('native context synchronization is atomic on parse failure and retry preserves owned identities', async () => {
  const document = await native.PDFDocument.create({ updateMetadata: false });
  document.addPage();
  const dictionary = document.context.obj({ Value: 1 });
  const reference = document.context.register(dictionary);
  await document.save();
  dictionary.set(native.PDFName.of('Value'), native.PDFNumber.of(2));
  class Mutable extends native.PDFObject {
    byte = '[';
    sizeInBytes() { return 1; }
    copyBytesInto(buffer, offset) { buffer[offset] = this.byte.charCodeAt(0); return 1; }
  }
  const invalid = new Mutable();
  const invalidRef = document.context.register(invalid);
  const before = document._native.save();
  await assert.rejects(document.save(), /UnterminatedArray/);
  assert.deepEqual(document._native.save(), before);
  assert.equal(document.context.lookup(invalidRef), invalid);
  invalid.byte = '7';
  const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
  assert.equal(parsed.context.lookup(oracleRef(reference)).lookup(upstream.PDFName.of('Value')).asNumber(), 2);
  assert.equal(parsed.context.lookup(oracleRef(invalidRef)).asNumber(), 7);
  assert.equal(document.context.getObjectRef(invalid), invalidRef);
});

test('context number objects serialize finite JS values outside native integer range', async () => {
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    document.addPage();
    const values = [1e21, -1e21, 1e100, Number.MAX_VALUE];
    const references = values.map(value => document.context.register(document.context.obj(value)));
    const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
    references.forEach((reference, index) => assert.equal(parsed.context.lookup(oracleRef(reference)).asNumber(), values[index]));
  }
});

test('serialization-time deletes are not lost between native context save snapshots', async () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    document.addPage();
    const victim = document.context.register(implementation.PDFNumber.of(10));
    class Mutator extends implementation.PDFObject {
      sizeInBytes() { return 1; }
      copyBytesInto(buffer, offset) { document.context.delete(victim); buffer[offset] = 55; return 1; }
    }
    document.context.register(new Mutator());
    const first = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
    assert.equal(document.context.lookup(victim), undefined);
    const second = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
    reports.push([first.context.lookup(oracleRef(victim))?.asNumber(), second.context.lookup(oracleRef(victim))]);
    const ordered = await implementation.PDFDocument.create({ updateMetadata: false });
    ordered.addPage();
    const calls = [];
    class Ordered extends implementation.PDFObject {
      constructor(id) { super(); this.id = id; }
      sizeInBytes() { return 1; }
      copyBytesInto(buffer, offset) { calls.push(this.id); buffer[offset] = 55; return 1; }
    }
    ordered.context.assign(implementation.PDFRef.of(100), new Ordered(100));
    ordered.context.assign(implementation.PDFRef.of(10), new Ordered(10));
    await ordered.save();
    assert.deepEqual(calls, [10, 100]);
  }
  assert.deepEqual(reports[1], reports[0]);
  assert.deepEqual(reports[1], [10, undefined]);
});

test('native graph batch handles forward stream lengths, binary payloads and transactional invalid input', async () => {
  mkdirSync('test-output', { recursive: true });
  const document = await native.PDFDocument.create({ updateMetadata: false });
  document.addPage();
  const body = Buffer.from('<< /Length 701 3 R >>\r\nstream\r\n\x00endstream\xff\r\nendstream', 'latin1');
  document._native.syncContextObjects([
    { reference: { id: 700, generation: 2 }, data: body },
    { reference: { id: 701, generation: 3 }, data: Buffer.from('11') },
    { reference: { id: 700, generation: 1 }, data: null },
  ]);
  body.fill(88);
  const parsed = await upstream.PDFDocument.load(document._native.save(), { updateMetadata: false });
  assert.deepEqual(Buffer.from(upstream.decodePDFRawStream(parsed.context.lookup(upstream.PDFRef.of(700, 2))).decode()), Buffer.from('\x00endstream\xff', 'latin1'));
  const before = document._native.save();
  writeFileSync('test-output/context-streams-native.pdf', before);
  for (const data of ['12 13', '<< /Length 20 >> stream\nbad\nendstream', '<< /Length 1 >> stream\nx', '<< /Length 1 >> stream\nx\nendstream junk']) {
    assert.throws(() => document._native.syncContextObjects([
      { reference: { id: 702, generation: 0 }, data: Buffer.from('[1 2]') },
      { reference: { id: 703, generation: 0 }, data: Buffer.from(data) },
    ]));
    assert.deepEqual(document._native.save(), before);
  }
});

test('stream length changes reparse native bodies and record the oracle indirect-length fallback', async () => {
  mkdirSync('test-output', { recursive: true });
  const reports = [];
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    document.addPage();
    const length = document.context.register(implementation.PDFNumber.of(3));
    const body = Buffer.from(`<< /Length ${length} >>\nstream\nabc\nendstream`, 'latin1');
    class Stream extends implementation.PDFObject {
      sizeInBytes() { return body.length; }
      copyBytesInto(buffer, offset) { buffer.set(body, offset); return body.length; }
    }
    const reference = document.context.register(new Stream());
    const payloads = [];
    for (const size of [3, 4, 3]) {
      document.context.assign(length, implementation.PDFNumber.of(size));
      const bytes = await document.save({ useObjectStreams: false });
      writeFileSync(`test-output/context-length-${size}-${label}.pdf`, bytes);
      const parsed = await upstream.PDFDocument.load(bytes, { updateMetadata: false });
      payloads.push(Buffer.from(upstream.decodePDFRawStream(parsed.context.lookup(oracleRef(reference))).decode()).toString('latin1'));
    }
    reports.push(payloads);
  }
  assert.deepEqual(reports[1], ['abc', 'abc\n', 'abc']);
  assert.deepEqual(reports[0], ['abc', 'abc', 'abc']);
});

test('partial context bridge rejects unsupported existing graph access rather than returning fake views', async () => {
  const document = await native.PDFDocument.create({ updateMetadata: false });
  const page = document.addPage();
  const context = document.context;
  assert.ok(context.lookup(page.ref) instanceof native.PDFPageLeaf);
  assert.throws(() => context.assign(page.ref, context.obj({ Type: 'Page' })), /Editing existing native graph/);
  assert.throws(() => context.delete(page.ref), /Deleting existing native graph/);
  assert.ok(context.enumerateIndirectObjects().some(([reference]) => reference === page.ref));
  assert.ok(Number.isInteger(context.largestObjectNumber) && context.largestObjectNumber >= 1);
  assert.throws(() => { context.trailerInfo = {}; }, /read-only/);
  const differentGeneration = native.PDFRef.of(page.ref.objectNumber, page.ref.generationNumber + 1);
  assert.equal(context.lookup(differentGeneration), undefined);
  assert.equal(context.delete(differentGeneration), false);
  assert.throws(() => context.assign(differentGeneration, native.PDFNull), /Editing existing native graph/);
  const originalUser = context.register(context.obj({ BeforeLoad: true }));
  const loaded = await native.PDFDocument.load(await document.save(), { updateMetadata: false });
  assert.ok(loaded.context.lookup(loaded.getPage(0).ref) instanceof native.PDFPageLeaf);
  assert.equal(loaded.context.lookup(originalUser, native.PDFDict).lookup(native.PDFName.of('BeforeLoad')).asBoolean(), true);
  const own = loaded.context.register(loaded.context.obj({ LoadedAppend: true }));
  const parsed = await upstream.PDFDocument.load(await loaded.save(), { updateMetadata: false });
  assert.equal(parsed.context.lookup(oracleRef(own)).lookup(upstream.PDFName.of('LoadedAppend')).asBoolean(), true);
});

test('loaded documents expose trailerInfo and largestObjectNumber as pdf-lib does', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const directory = path.join(__dirname, '..', 'reference', 'pdf-lib', 'assets', 'pdfs');
  if (!fs.existsSync(directory)) return;
  let compared = 0;
  for (const name of fs.readdirSync(directory).filter(file => file.endsWith('.pdf')).sort()) {
    const bytes = fs.readFileSync(path.join(directory, name));
    let theirs;
    try { theirs = await upstream.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false }); } catch { continue; }
    const ours = await native.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    for (const key of ['Root', 'Info', 'ID', 'Encrypt']) {
      // pdf-lib reads only the first-page trailer of linearized files, which
      // has no Info or ID; bm-pdf reads the document's (and its metadata with it).
      if (name.startsWith('linearized') && (key === 'Info' || key === 'ID') && theirs.context.trailerInfo[key] === undefined) continue;
      assert.equal(String(ours.context.trailerInfo[key]), String(theirs.context.trailerInfo[key]), `${name}: trailerInfo.${key}`);
    }
    // pdf-lib counts the objects it kept; bm-pdf also counts the file's
    // cross-reference and object streams, so it can be larger, never smaller:
    // numbers above it are free either way.
    assert.ok(ours.context.largestObjectNumber >= theirs.context.largestObjectNumber, `${name}: largestObjectNumber`);
    const fresh = ours.context.register(ours.context.obj({ Fresh: true }));
    assert.equal(fresh.objectNumber, ours.context.largestObjectNumber, `${name}: register takes the next number`);
    compared++;
  }
  assert.ok(compared >= 10);
});

test('a link annotation built with context.obj and register round-trips', async () => {
  const document = await native.PDFDocument.create({ updateMetadata: false });
  const page = document.addPage();
  const { context } = document;
  const link = context.register(context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [10, 10, 110, 30], Border: [0, 0, 0],
    A: { Type: 'Action', S: 'URI', URI: native.PDFString.of('https://example.com/') },
  }));
  page.node.set(native.PDFName.of('Annots'), context.obj([link]));
  const parsed = await upstream.PDFDocument.load(await document.save());
  const annots = parsed.getPage(0).node.Annots();
  assert.equal(annots.size(), 1);
  const action = parsed.context.lookup(annots.get(0)).lookup(upstream.PDFName.of('A'));
  assert.equal(action.lookup(upstream.PDFName.of('URI')).decodeText(), 'https://example.com/');
});
