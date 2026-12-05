'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');

function contextFor(implementation) {
  const objects = new Map();
  const calls = [];
  const resolve = value => value instanceof implementation.PDFRef ? objects.get(value.toString()) : value;
  const context = {
    objects, calls,
    lookup(value, ...types) {
      calls.push(['lookup', value?.toString(), types.map(type => type === implementation.PDFNull ? 'PDFNull' : type.name)]);
      const resolved = resolve(value);
      if (!types.length || types.some(type => type === implementation.PDFNull ? resolved === type : resolved instanceof type)) return resolved;
      throw new Error('Wrong lookup type');
    },
    lookupMaybe(value, ...types) {
      calls.push(['lookupMaybe', value?.toString(), types.map(type => type === implementation.PDFNull ? 'PDFNull' : type.name)]);
      const resolved = resolve(value);
      if (!resolved || resolved === implementation.PDFNull && !types.includes(implementation.PDFNull)) return undefined;
      if (types.some(type => type === implementation.PDFNull ? resolved === type : resolved instanceof type)) return resolved;
      throw new Error('Wrong lookup type');
    },
  };
  return context;
}

function compareBytes(actual, expected) {
  assert.equal(actual.toString(), expected.toString());
  assert.equal(actual.sizeInBytes(), expected.sizeInBytes());
  for (const offset of [-1, 0, 3]) for (const size of [0, 1, 6, actual.sizeInBytes() + 8]) {
    const actualBytes = new Uint8Array(size).fill(0xcc);
    const expectedBytes = new Uint8Array(size).fill(0xcc);
    assert.equal(actual.copyBytesInto(actualBytes, offset), expected.copyBytesInto(expectedBytes, offset));
    assert.deepEqual(actualBytes, expectedBytes);
  }
}

test('PDFArray mutations, shallow clones, snapshots and identity match upstream', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const context = contextFor(implementation);
    const array = implementation.PDFArray.withContext(context);
    const number = implementation.PDFNumber.of(10);
    const other = implementation.PDFNumber.of(20);
    assert.ok(array instanceof implementation.PDFObject);
    assert.equal(array.push(number), undefined);
    array.insert(0, other);
    array.insert(-1, implementation.PDFBool.True);
    array.insert(99, implementation.PDFNull);
    assert.equal(array.indexOf(number), 2);
    assert.equal(array.indexOf(implementation.PDFNumber.of(10)), undefined);
    const snapshot = array.asArray();
    snapshot.pop();
    assert.equal(array.size(), 4);
    const clone = array.clone();
    const foreign = contextFor(implementation);
    const transferred = array.clone(foreign);
    assert.equal(clone.get(2), number);
    assert.equal(transferred.get(2), number);
    assert.equal(transferred.context, foreign);
    assert.equal(clone.context, context);
    clone.set(0, number);
    assert.equal(array.get(0), other);
    array.remove(-1);
    array.remove(99);
    reports.push([array.toString(), clone.toString(), array.size(), array.get(99)]);
    const cyclic = implementation.PDFArray.withContext(context);
    cyclic.push(cyclic);
    assert.equal(cyclic.clone().get(0), cyclic);
    const sparse = implementation.PDFArray.withContext(context);
    sparse.set(3, number);
    assert.equal(sparse.size(), 4);
    assert.equal(sparse.get(0), undefined);
    assert.throws(() => sparse.toString(), TypeError);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('PDFDict map aliasing, insertion order, snapshots and shallow clones match upstream', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const context = contextFor(implementation);
    const key = implementation.PDFName.of;
    const map = new Map([[key('A'), implementation.PDFNumber.of(1)]]);
    const dictionary = implementation.PDFDict.fromMapWithContext(map, context);
    const child = implementation.PDFArray.withContext(context);
    dictionary.set(key('Child'), child);
    map.set(key('B'), implementation.PDFBool.False);
    assert.equal(dictionary.get(key('Child')), child);
    assert.equal(map.get(key('Child')), child);
    const clone = dictionary.clone();
    const foreign = contextFor(implementation);
    const transferred = dictionary.clone(foreign);
    assert.equal(transferred.context, foreign);
    assert.equal(clone.context, context);
    assert.equal(clone.get(key('Child')), child);
    const snapshot = dictionary.asMap();
    snapshot.delete(key('A'));
    assert.equal(dictionary.has(key('A')), true);
    dictionary.keys().pop();
    dictionary.values().pop();
    dictionary.entries().pop();
    dictionary.set(key('A'), implementation.PDFNumber.of(3));
    assert.equal(dictionary.delete(key('B')), true);
    assert.equal(dictionary.delete(key('B')), false);
    reports.push([dictionary.toString(), clone.toString(), dictionary.keys().map(String)]);
    const cycle = implementation.PDFDict.withContext(context);
    cycle.set(key('Self'), cycle);
    assert.equal(cycle.clone().get(key('Self')), cycle);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('array/dictionary lookup delegates to the supplied context and preserves null filtering', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const context = contextFor(implementation);
    const key = implementation.PDFName.of;
    const reference = implementation.PDFRef.of(17, 3);
    context.objects.set(reference.toString(), implementation.PDFNull);
    const dictionary = implementation.PDFDict.withContext(context);
    dictionary.set(key('Null'), implementation.PDFNull);
    dictionary.set(key('Reference'), reference);
    assert.equal(dictionary.get(key('Null')), undefined);
    assert.equal(dictionary.get(key('Null'), true), implementation.PDFNull);
    assert.equal(dictionary.has(key('Null')), false);
    assert.equal(dictionary.has(key('Reference')), true);
    assert.equal(dictionary.lookup(key('Reference')), undefined);
    assert.equal(dictionary.lookup(key('Reference'), implementation.PDFNull), implementation.PDFNull);
    assert.equal(dictionary.lookupMaybe(key('Null'), implementation.PDFNull), implementation.PDFNull);
    assert.equal(dictionary.lookupMaybe(key('Reference'), implementation.PDFNumber), undefined);
    dictionary.set(key('Value'), implementation.PDFString.of('value'));
    assert.equal(dictionary.lookup(key('Value'), implementation.PDFString, implementation.PDFHexString).asString(), 'value');
    const array = implementation.PDFArray.withContext(context);
    array.push(reference);
    assert.equal(array.lookup(0), implementation.PDFNull);
    assert.equal(array.lookupMaybe(0, implementation.PDFNumber), undefined);
    assert.equal(array.lookup(0, implementation.PDFNull), implementation.PDFNull);
    const failure = new Error('Context failure');
    context.lookup = () => { throw failure; };
    assert.throws(() => dictionary.lookup(key('Value')), caught => caught === failure);
    reports.push(context.calls);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('rectangle conversion and alternating numeric scaling replace refs without mutating shared numbers', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const context = contextFor(implementation);
    const array = implementation.PDFArray.withContext(context);
    const reference = implementation.PDFRef.of(7);
    const shared = implementation.PDFNumber.of(10);
    context.objects.set(reference.toString(), shared);
    for (const value of [reference, implementation.PDFNumber.of(-20), implementation.PDFNumber.of(5), implementation.PDFNumber.of(10)]) array.push(value);
    assert.deepEqual(array.asRectangle(), { x: 10, y: -20, width: -5, height: 30 });
    array.push(implementation.PDFBool.True);
    array.push(implementation.PDFNull);
    assert.throws(() => array.asRectangle(), failure => failure instanceof Error && failure.message === new implementation.PDFArrayIsNotRectangleError(6).message && (implementation === upstream || failure instanceof native.PDFArrayIsNotRectangleError));
    array.scalePDFNumbers(2, 3);
    assert.equal(shared.asNumber(), 10);
    assert.ok(array.get(0) instanceof implementation.PDFNumber);
    reports.push(array.toString());
  }
  assert.equal(reports[1], reports[0]);
  assert.equal(new native.PDFArrayIsNotRectangleError(5).message, new upstream.PDFArrayIsNotRectangleError(5).message);
});

test('unique dictionary keys use context suffixes and include null-valued collisions', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const calls = [];
    const candidates = ['tag-0000000000', 'tag-1111111111', 'tag-2222222222'];
    const context = { addRandomSuffix(tag, length) { calls.push([tag, length]); return candidates.shift(); } };
    const dictionary = implementation.PDFDict.withContext(context);
    dictionary.set(implementation.PDFName.of('tag-0000000000'), implementation.PDFNull);
    dictionary.set(implementation.PDFName.of('tag-1111111111'), implementation.PDFBool.True);
    reports.push([dictionary.uniqueKey('tag').toString(), calls, dictionary.keys().map(String)]);
  }
  assert.deepEqual(reports[1], reports[0]);
});

function nested(implementation) {
  const array = implementation.PDFArray.withContext(undefined);
  const dictionary = implementation.PDFDict.withContext(undefined);
  for (const value of [implementation.PDFBool.True, implementation.PDFNull, implementation.PDFNumber.of(-12.5), implementation.PDFRef.of(17, 3), implementation.PDFString.of('raw \u03a9\ud800'), implementation.PDFHexString.of('AB C')]) array.push(value);
  dictionary.set(implementation.PDFName.of('A #B'), array);
  dictionary.set(implementation.PDFName.of('Raw'), implementation.PDFInvalidObject.of(Uint8Array.from([0, 255, 128, 10])));
  return dictionary;
}

test('native container formatting and nested byte-copy semantics retain Unicode, raw bytes and partial targets', () => {
  compareBytes(nested(native), nested(upstream));
  compareBytes(native.PDFArray.withContext(undefined), upstream.PDFArray.withContext(undefined));
  compareBytes(native.PDFDict.withContext(undefined), upstream.PDFDict.withContext(undefined));
  const actual = native.PDFArray.withContext(undefined);
  const expected = upstream.PDFArray.withContext(undefined);
  const text = 'x'.repeat(25000) + '\ud800\u03a9';
  actual.push(native.PDFString.of(text));
  expected.push(upstream.PDFString.of(text));
  compareBytes(actual, expected);
  for (const type of ['PDFString', 'PDFHexString']) {
    const actualValue = native[type].of('ABCD');
    const expectedValue = upstream[type].of('ABCD');
    actualValue.toString = expectedValue.toString = () => 'Diagnostic only';
    compareBytes(actualValue, expectedValue);
    const actualContainer = native.PDFArray.withContext(undefined);
    const expectedContainer = upstream.PDFArray.withContext(undefined);
    actualContainer.push(actualValue);
    expectedContainer.push(expectedValue);
    compareBytes(actualContainer, expectedContainer);
  }
});

test('base PDFObject abstract errors and primitive partial-copy behavior match upstream', () => {
  for (const implementation of [upstream, native]) {
    class Example extends implementation.PDFObject {}
    for (const object of [new implementation.PDFObject(), new Example()]) for (const method of ['clone', 'toString', 'sizeInBytes', 'copyBytesInto']) {
      assert.throws(() => object[method](new Uint8Array(0), 0), failure => failure instanceof Error && failure.message === new implementation.MethodNotImplementedError(object.constructor.name, method).message && (implementation === upstream || failure instanceof native.MethodNotImplementedError));
    }
  }
  for (const [actual, expected] of [
    [native.PDFNumber.of(12), upstream.PDFNumber.of(12)],
    [native.PDFName.of('A #B'), upstream.PDFName.of('A #B')],
    [native.PDFString.of('\u03a9\ud800'), upstream.PDFString.of('\u03a9\ud800')],
    [native.PDFHexString.of('AB C'), upstream.PDFHexString.of('AB C')],
  ]) compareBytes(actual, expected);
  assert.equal(new upstream.MethodNotImplementedError('PDFObject', 'clone') instanceof upstream.MethodNotImplementedError, false);
  assert.equal(new upstream.PDFArrayIsNotRectangleError(3) instanceof upstream.PDFArrayIsNotRectangleError, false);
  assert.equal(new native.MethodNotImplementedError('PDFObject', 'clone') instanceof native.MethodNotImplementedError, true);
});

test('arrays and dictionaries serialize through real native page operators and survive save/load', async () => {
  mkdirSync('test-output', { recursive: true });
  const streams = [];
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    const page = document.addPage([250, 100]);
    if (implementation === upstream) page.node.setFontDictionary(implementation.PDFName.of('F4'), document.embedStandardFont('Helvetica').ref);
    const properties = implementation.PDFDict.withContext(document.context);
    properties.set(implementation.PDFName.of('MCID'), implementation.PDFNumber.of(7));
    properties.set(implementation.PDFName.of('ActualText'), implementation.PDFHexString.fromText('ARRAY'));
    const array = implementation.PDFArray.withContext(document.context);
    array.push(implementation.PDFHexString.of('41'));
    array.push(implementation.PDFNumber.of(-20));
    array.push(implementation.PDFHexString.of('52524159'));
    const operator = implementation.PDFOperator.of('TJ', [array]);
    const cloned = operator.clone(document.context);
    assert.notEqual(cloned.args[0], array);
    assert.equal(cloned.args[0].get(0), array.get(0));
    page.pushOperators(
      implementation.PDFOperator.of('BDC', [implementation.PDFName.of('Span'), properties]),
      implementation.beginText(), implementation.setFontAndSize('F4', 18), implementation.setTextMatrix(1, 0, 0, 1, 10, 40), cloned,
      implementation.endText(), implementation.endMarkedContent(),
    );
    const bytes = await document.save();
    writeFileSync(`test-output/collection-operators-${label}.pdf`, bytes);
    const parsed = await upstream.PDFDocument.load(bytes, { updateMetadata: false });
    const content = Buffer.concat(parsed.getPage(0).node.Contents().asArray().map(reference => Buffer.from(upstream.decodePDFRawStream(parsed.context.lookup(reference)).decode())));
    assert.ok(content.includes(Buffer.from('[ <41> -20 <52524159> ] TJ')));
    assert.ok(content.includes(Buffer.from('/MCID 7\n/ActualText <FEFF00410052005200410059>')));
    streams.push(content);
    const reopened = await implementation.PDFDocument.load(bytes, { updateMetadata: false });
    assert.equal(reopened.getPageCount(), 1);
  }
  assert.deepEqual(streams[1], streams[0]);
});
