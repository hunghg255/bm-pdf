'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const { inflateSync } = require('node:zlib');
const upstream = require('pdf-lib');
const native = require('..');

function decoded(stream) { return stream.encode ? inflateSync(stream.getContents()) : Buffer.from(stream.getContents()); }

test('Cache preserves source lazy identity, falsy population, invalidation and exception retry', () => {
  for (const implementation of [upstream, native]) {
    let calls = 0;
    const value = {};
    const cache = implementation.Cache.populatedBy(() => { calls++; return value; });
    assert.equal(cache.getValue(), undefined);
    assert.equal(calls, 0);
    assert.equal(cache.access(), value);
    assert.equal(cache.access(), value);
    assert.equal(calls, 1);
    cache.invalidate();
    assert.equal(cache.getValue(), undefined);
    cache.populate = () => { calls++; throw new Error('retry'); };
    assert.throws(() => cache.access(), /retry/);
    assert.equal(cache.getValue(), undefined);
    cache.populate = () => { calls++; return 0; };
    assert.equal(cache.access(), 0);
    assert.equal(cache.access(), 0);
    assert.equal(calls, 4);
  }
});

test('flate stream subclasses cache native compression and retain source abstract methods', () => {
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    const abstract = new implementation.PDFFlateStream(context.obj({}), false);
    assert.throws(() => abstract.getUnencodedContents(), { message: 'Method PDFFlateStream.getUnencodedContents() not implemented' });
    assert.throws(() => abstract.getContentsString(), { message: 'Method PDFFlateStream.getContentsString() not implemented' });
    for (const encode of [false, true]) {
      let calls = 0;
      const input = Uint8Array.from([0, 255, 13, 10]);
      class Custom extends implementation.PDFFlateStream {
        getUnencodedContents() { calls++; return input; }
      }
      const stream = new Custom(context.obj({}), encode);
      assert.ok(stream.contentsCache instanceof implementation.Cache);
      const first = stream.getContents();
      assert.equal(stream.getContents(), first);
      assert.equal(stream.getContentsSize(), first.length);
      assert.equal(calls, 1);
      assert.deepEqual(decoded(stream), Buffer.from(input));
      assert.equal(stream.dict.get(implementation.PDFName.of('Filter'))?.toString(), encode ? '/FlateDecode' : undefined);
      stream.contentsCache.invalidate();
      assert.deepEqual(decoded(stream), Buffer.from(input));
      assert.equal(calls, 2);
      if (!encode) assert.equal(stream.getContents(), input);
    }
  }
});

function operators(implementation, context) {
  return [
    implementation.PDFOperator.of('BDC', [implementation.PDFName.of('Tag'), context.obj({ ActualText: implementation.PDFString.of('caf\u00e9\u0101') })]),
    implementation.pushGraphicsState(), implementation.rectangle(1, 2, 3, 4), implementation.fill(),
    implementation.popGraphicsState(), implementation.endMarkedContent(),
  ];
}

test('content stream operator bytes, diagnostic strings, empty streams and short writes match upstream', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    const states = [];
    for (const encode of [false, true]) {
      const stream = implementation.PDFContentStream.of(context.obj({ Tag: 'keep' }), operators(implementation, context), encode);
      assert.ok(stream instanceof implementation.PDFFlateStream);
      assert.ok(stream instanceof implementation.PDFStream);
      assert.equal(stream.getUnencodedContentsSize(), stream.getUnencodedContents().length);
      assert.deepEqual(decoded(stream), Buffer.from(stream.getUnencodedContents()));
      const bytes = new Uint8Array(stream.sizeInBytes());
      assert.equal(stream.copyBytesInto(bytes, 0), bytes.length);
      assert.equal(stream.dict.lookup(implementation.PDFName.of('Length')).asNumber(), stream.getContentsSize());
      const targets = [];
      if (!encode) for (const size of [0, 9, bytes.length + 5]) {
        const target = new Uint8Array(size).fill(99);
        targets.push([stream.copyBytesInto(target, 2), Array.from(target)]);
      }
      states.push([stream.getContentsString(), Array.from(stream.getUnencodedContents()), encode ? undefined : stream.toString(), targets]);
      const empty = implementation.PDFContentStream.of(context.obj({}), [], encode);
      assert.deepEqual(decoded(empty), Buffer.alloc(0));
    }
    reports.push(states);
    const diagnostic = implementation.PDFContentStream.of(context.obj({}), [{ [Symbol.toPrimitive](hint) { return hint; } }], false);
    assert.equal(diagnostic.getContentsString(), 'default\n');
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('content stream push follows source cached-byte semantics and clones start with a fresh cache', () => {
  for (const implementation of [upstream, native]) for (const encode of [false, true]) {
    const context = implementation.PDFContext.create();
    const list = [];
    const stream = implementation.PDFContentStream.of(context.obj({ Child: [1] }), list, encode);
    assert.equal(stream.operators, list);
    const cached = stream.getContents();
    stream.push(implementation.pushGraphicsState());
    assert.equal(list.length, 1);
    assert.equal(stream.getContentsString(), 'q\n');
    assert.equal(stream.getContents(), cached);
    assert.deepEqual(decoded(stream), Buffer.alloc(0));
    const other = implementation.PDFContext.create();
    const clone = stream.clone(other);
    assert.equal(clone.dict.context, other);
    assert.notEqual(clone.dict, stream.dict);
    assert.notEqual(clone.operators, stream.operators);
    assert.notEqual(clone.operators[0], stream.operators[0]);
    assert.equal(clone.dict.lookup(implementation.PDFName.of('Child')), stream.dict.lookup(implementation.PDFName.of('Child')));
    assert.deepEqual(decoded(clone), Buffer.from('q\n'));
    stream.contentsCache.invalidate();
    assert.deepEqual(decoded(stream), Buffer.from('q\n'));
    stream.push(implementation.popGraphicsState());
    stream.contentsCache.invalidate();
    assert.deepEqual(decoded(stream), Buffer.from('q\nQ\n'));
  }
});

test('context content/form helpers set source defaults, overrides and cached graphics-state references', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    const form = context.formXObject([], { Type: 'ignored', Subtype: 'ignored', Matrix: [2, 0, 0, 2, 3, 4], Private: true });
    const key = implementation.PDFName.of;
    assert.equal(form.dict.lookup(key('Type')).toString(), '/XObject');
    assert.equal(form.dict.lookup(key('Subtype')).toString(), '/Form');
    assert.equal(form.dict.lookup(key('BBox')).toString(), '[ 0 0 0 0 ]');
    const content = context.contentStream([implementation.pushGraphicsState()]);
    assert.ok(content instanceof implementation.PDFContentStream);
    assert.equal(content.encode, true);
    const push = context.getPushGraphicsStateContentStream();
    const pop = context.getPopGraphicsStateContentStream();
    assert.equal(context.getPushGraphicsStateContentStream(), push);
    assert.equal(context.getPopGraphicsStateContentStream(), pop);
    assert.notEqual(push, pop);
    assert.deepEqual(decoded(context.lookup(push, implementation.PDFContentStream)), Buffer.from('q\n'));
    assert.deepEqual(decoded(context.lookup(pop, implementation.PDFContentStream)), Buffer.from('Q\n'));
    assert.equal(context.delete(push), true);
    assert.equal(context.getPushGraphicsStateContentStream(), push);
    assert.equal(context.lookup(push), undefined);
    reports.push([form.dict.lookup(key('Matrix')).toString(), context.enumerateIndirectObjects().map(([reference]) => reference.toString())]);
  }
  assert.deepEqual(reports[1], reports[0]);
});

async function fixture(compressed) {
  const document = await upstream.PDFDocument.create({ updateMetadata: false });
  const page = document.addPage([100, 100]);
  page.pushOperators(upstream.pushGraphicsState(), upstream.popGraphicsState());
  const content = page.node.Contents().get(0);
  const contents = document.context.register(document.context.obj([content]));
  const resources = document.context.register(document.context.obj({ XObject: {} }));
  page.node.set(upstream.PDFName.of('Contents'), contents);
  page.node.set(upstream.PDFName.of('Resources'), resources);
  return { bytes: await document.save({ useObjectStreams: compressed }), content, contents, resources };
}

function reference(value, implementation) { return implementation.PDFRef.of(value.objectNumber, value.generationNumber); }

test('registered content streams and form XObjects drive loaded page resources and repeated saves', async () => {
  mkdirSync('test-output', { recursive: true });
  for (const compressed of [false, true]) {
    const input = await fixture(compressed);
    const reports = [];
    for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
      const document = await implementation.PDFDocument.load(input.bytes, { updateMetadata: false });
      const context = document.context;
      const key = implementation.PDFName.of;
      const form = context.formXObject([implementation.setFillingRgbColor(1, 0, 0), implementation.rectangle(0, 0, 20, 20), implementation.fill()], { BBox: [0, 0, 20, 20], Resources: {} });
      const formReference = context.register(form);
      const main = context.contentStream([implementation.translate(30, 40), implementation.drawObject(key('CustomForm'))]);
      context.assign(reference(input.content, implementation), main);
      const contents = context.lookup(reference(input.contents, implementation), implementation.PDFArray);
      contents.set(0, context.getPushGraphicsStateContentStream());
      contents.push(reference(input.content, implementation));
      contents.push(context.getPopGraphicsStateContentStream());
      context.lookup(reference(input.resources, implementation), implementation.PDFDict).lookup(key('XObject'), implementation.PDFDict).set(key('CustomForm'), formReference);
      const states = [];
      for (let round = 0; round < 2; round++) {
        const bytes = await document.save({ useObjectStreams: false });
        writeFileSync(`test-output/context-content-streams-${compressed}-${label}.pdf`, bytes);
        const parsed = await upstream.PDFDocument.load(bytes, { updateMetadata: false });
        const savedContents = parsed.getPage(0).node.Contents();
        assert.equal(savedContents.size(), 3);
        assert.equal(Buffer.from(upstream.decodePDFRawStream(savedContents.lookup(0, upstream.PDFRawStream)).decode()).toString(), 'q\n');
        assert.equal(Buffer.from(upstream.decodePDFRawStream(savedContents.lookup(2, upstream.PDFRawStream)).decode()).toString(), 'Q\n');
        const saved = parsed.getPage(0).node.Resources().lookup(upstream.PDFName.of('XObject')).lookup(upstream.PDFName.of('CustomForm'), upstream.PDFRawStream);
        states.push(Buffer.from(upstream.decodePDFRawStream(saved).decode()).toString('latin1'));
        if (round === 0) {
          form.push(implementation.setFillingRgbColor(0, 0, 1), implementation.rectangle(0, 0, 10, 10), implementation.fill());
          form.contentsCache.invalidate();
        }
      }
      assert.equal(context.lookup(formReference), form);
      reports.push(states);
    }
    assert.deepEqual(reports[1], reports[0]);
    assert.equal(reports[1][1], '1 0 0 rg\n0 0 20 20 re\nf\n0 0 1 rg\n0 0 10 10 re\nf\n');
  }
});

test('failed custom operator serialization preserves native graph bytes and retries with the same stream identity', async () => {
  const input = await fixture(false);
  const document = await native.PDFDocument.load(input.bytes, { updateMetadata: false });
  const before = document._native.save();
  const invalid = { sizeInBytes() { return 3; }, copyBytesInto() { throw new Error('operator retry'); } };
  const stream = native.PDFContentStream.of(document.context.obj({}), [invalid], false);
  const selected = reference(input.content, native);
  document.context.assign(selected, stream);
  await assert.rejects(document.save(), /operator retry/);
  assert.deepEqual(document._native.save(), before);
  assert.equal(document.context.lookup(selected), stream);
  stream.operators[0] = native.pushGraphicsState();
  const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
  assert.equal(Buffer.from(parsed.context.lookup(input.content).getContents()).toString(), 'q\n');
});
