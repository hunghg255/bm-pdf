'use strict';

// Saves the native graph as it is, without first writing pending JS edits.
const rawSave = document => require('../lib/native/state').rawMethods.save.call(document._native);

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const { inflateSync } = require('node:zlib');
const upstream = require('pdf-lib');
const native = require('..');

function serialize(object) {
  const bytes = new Uint8Array(object.sizeInBytes());
  assert.equal(object.copyBytesInto(bytes, 0), bytes.length);
  return bytes;
}

test('raw stream serialization, Length updates, offsets and partial targets match upstream', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    const dict = context.obj({ Private: implementation.PDFString.of('a\\n'), Length: 999 });
    const data = Uint8Array.from([0, 255, 13, 10, 65]);
    const stream = implementation.PDFRawStream.of(dict, data);
    assert.ok(stream instanceof implementation.PDFStream);
    assert.equal(stream.dict, dict);
    assert.equal(stream.getContents(), data);
    assert.equal(stream.getContentsSize(), 5);
    assert.equal(stream.getContentsString(), '\x00\xff\r\nA');
    assert.equal(dict.lookup(implementation.PDFName.of('Length')).asNumber(), 999);
    const text = stream.toString();
    assert.equal(dict.lookup(implementation.PDFName.of('Length')).asNumber(), 5);
    const bytes = serialize(stream);
    const targets = [];
    for (const size of [0, 4, bytes.length + 8]) {
      const buffer = new Uint8Array(size).fill(88);
      const written = stream.copyBytesInto(buffer, 3);
      targets.push([written, Array.from(buffer)]);
    }
    reports.push([text, Array.from(bytes), targets]);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('raw stream cloning retains shallow dictionaries and source byte-view ownership rules', () => {
  for (const implementation of [upstream, native]) {
    for (const data of [Uint8Array.from([1, 2, 3]), Buffer.from([1, 2, 3])]) {
      const context = implementation.PDFContext.create();
      const other = implementation.PDFContext.create();
      const nested = context.obj([1]);
      const stream = implementation.PDFRawStream.of(context.obj({ Nested: nested }), data);
      const clone = stream.clone(other);
      assert.notEqual(clone.dict, stream.dict);
      assert.equal(clone.dict.context, other);
      assert.equal(clone.dict.lookup(implementation.PDFName.of('Nested')), nested);
      clone.contents[0] = 9;
      assert.equal(stream.contents[0], Buffer.isBuffer(data) ? 9 : 1);
      const copy = stream.asUint8Array();
      copy[1] = 8;
      assert.equal(stream.contents[1], Buffer.isBuffer(data) ? 8 : 2);
    }
    const stream = new implementation.PDFStream(implementation.PDFContext.create().obj({}));
    for (const method of ['clone', 'getContentsString', 'getContents', 'getContentsSize']) {
      assert.throws(() => stream[method](), { message: `Method PDFStream.${method}() not implemented` });
    }
  }
});

test('context stream helpers preserve input views, UTF16 low bytes and native flate payloads', async () => {
  mkdirSync('test-output', { recursive: true });
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const context = implementation.PDFContext.create();
    const view = Uint8Array.from([1, 2, 255]);
    assert.equal(context.stream(view).contents, view);
    const dict = context.obj({ Custom: 'value' });
    assert.equal(context.stream(view, dict).dict, dict);
    const text = 'caf\u00e9\u0101\ud83d\udcc4';
    assert.deepEqual(Array.from(context.stream(text).contents), [99, 97, 102, 233, 1, 61, 196]);
    for (const contents of ['', text, view, new Uint8Array(100000).fill(255)]) {
      const compressed = context.flateStream(contents, { Filter: 'DCTDecode', Private: 'keep' });
      assert.equal(compressed.dict.lookup(implementation.PDFName.of('Filter')).toString(), '/FlateDecode');
      assert.equal(compressed.dict.lookup(implementation.PDFName.of('Private')).toString(), '/keep');
      assert.deepEqual(inflateSync(compressed.contents), Buffer.from(context.stream(contents).contents));
    }
    const large = new Uint8Array(100000).fill(255);
    assert.equal(context.stream(large).getContentsString(), '\xff'.repeat(large.length));
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    document.addPage();
    const selected = document.context.register(context.flateStream(Uint8Array.from([0, 255, 13, 10, 65]), { Private: 'helper' }));
    writeFileSync(`test-output/context-flate-helper-${label}.pdf`, await document.save({ useObjectStreams: false }));
    writeFileSync(`test-output/context-flate-helper-${label}.json`, JSON.stringify([selected.objectNumber, selected.generationNumber]));
  }
});

async function fixture(compressed) {
  const document = await upstream.PDFDocument.create({ updateMetadata: false });
  const page = document.addPage([100, 100]);
  page.pushOperators(upstream.pushGraphicsState(), upstream.popGraphicsState());
  const raw = document.context.register(document.context.stream(Uint8Array.from([0, 255, 13, 10, 65]), {
    Private: { Values: [1, false] }, Text: upstream.PDFString.of('raw\\ntext'),
  }));
  page.node.set(upstream.PDFName.of('PrivateStream'), raw);
  return { bytes: await document.save({ useObjectStreams: compressed }), raw, content: page.node.Contents().get(0) };
}

function reference(value, implementation) { return implementation.PDFRef.of(value.objectNumber, value.generationNumber); }

test('loaded streams expose raw types and persist nested dictionary, byte and page-content mutations', async () => {
  mkdirSync('test-output', { recursive: true });
  for (const compressed of [false, true]) {
    const input = await fixture(compressed);
    const reports = [];
    for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
      const document = await implementation.PDFDocument.load(input.bytes, { updateMetadata: false });
      const context = document.context;
      const key = implementation.PDFName.of;
      const selected = reference(input.raw, implementation);
      const stream = context.lookup(selected, implementation.PDFRawStream);
      assert.equal(context.lookup(selected, implementation.PDFStream), stream);
      assert.equal(context.lookup(selected), stream);
      assert.equal(context.getObjectRef(stream), selected);
      assert.ok(stream.contents instanceof Uint8Array);
      assert.equal(Buffer.isBuffer(stream.contents), false);
      stream.getContents()[0] = 7;
      stream.dict.lookup(key('Private'), implementation.PDFDict).lookup(key('Values'), implementation.PDFArray).push(implementation.PDFNumber.of(9));
      const content = context.lookup(reference(input.content, implementation), implementation.PDFRawStream);
      content.dict.delete(key('Filter'));
      content.contents = Buffer.from('0 0 10 10 re f');
      const states = [];
      for (let round = 0; round < 2; round++) {
        const bytes = await document.save({ useObjectStreams: false });
        writeFileSync(`test-output/context-raw-streams-${compressed}-${label}.pdf`, bytes);
        const parsed = await upstream.PDFDocument.load(bytes, { updateMetadata: false });
        const saved = parsed.context.lookup(input.raw, upstream.PDFRawStream);
        states.push([Array.from(saved.contents), saved.dict.lookup(upstream.PDFName.of('Length')).asNumber(), saved.dict.lookup(upstream.PDFName.of('Private')).lookup(upstream.PDFName.of('Values')).toString()]);
        if (round === 0) stream.contents = Uint8Array.from([8, 0, 255]);
      }
      assert.equal(context.lookup(selected), stream);
      reports.push(states);
    }
    assert.deepEqual(reports[1], reports[0]);
    writeFileSync(`test-output/context-raw-streams-${compressed}.json`, JSON.stringify({ raw: [input.raw.objectNumber, input.raw.generationNumber], content: [input.content.objectNumber, input.content.generationNumber] }));
  }
});

test('stream lookup preserves indirect Length without eager serialization side effects', async () => {
  const bodies = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /Resources <<>> /MediaBox [0 0 100 100] /Contents 4 0 R >>', '<< /Length 5 0 R >>\nstream\nabc\nendstream', '3'];
  let bytes = '%PDF-1.7\n';
  const offsets = [];
  for (const [index, body] of bodies.entries()) {
    offsets.push(Buffer.byteLength(bytes, 'latin1'));
    bytes += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xref = Buffer.byteLength(bytes, 'latin1');
  bytes += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(Buffer.from(bytes, 'latin1'), { updateMetadata: false });
    const stream = document.context.lookup(implementation.PDFRef.of(4), implementation.PDFRawStream);
    assert.equal(stream.dict.get(implementation.PDFName.of('Length')), implementation.PDFRef.of(5));
    assert.equal(document.context.lookup(implementation.PDFRef.of(4)), stream);
    assert.equal(stream.dict.get(implementation.PDFName.of('Length')), implementation.PDFRef.of(5));
    assert.equal(Buffer.from(stream.contents).toString(), 'abc');
    await document.save({ useObjectStreams: false });
    assert.equal(stream.dict.lookup(implementation.PDFName.of('Length')).asNumber(), 3);
  }
});

test('existing raw streams can be deleted unread, revived and copied before source save', async () => {
  const input = await fixture(true);
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(input.bytes, { updateMetadata: false });
    const selected = reference(input.raw, implementation);
    assert.equal(document.context.delete(selected), true);
    assert.equal(document.context.delete(selected), false);
    assert.equal(document.context.lookup(selected), undefined);
    const revived = document.context.stream(Uint8Array.from([9, 8, 7]), { Revived: true });
    document.context.assign(selected, revived);
    const destination = await implementation.PDFDocument.create({ updateMetadata: false });
    const [page] = await destination.copyPages(document, [0]);
    destination.addPage(page);
    const parsed = await upstream.PDFDocument.load(await destination.save({ useObjectStreams: false }), { updateMetadata: false });
    const saved = parsed.getPage(0).node.lookup(upstream.PDFName.of('PrivateStream'), upstream.PDFRawStream);
    reports.push([Array.from(saved.contents), saved.dict.lookup(upstream.PDFName.of('Revived')).asBoolean()]);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('failed raw-stream dictionary batches preserve native bytes and retained payload identity for retry', async () => {
  const input = await fixture(false);
  const document = await native.PDFDocument.load(input.bytes, { updateMetadata: false });
  const selected = reference(input.raw, native);
  const stream = document.context.lookup(selected, native.PDFRawStream);
  const original = document._native.save();
  class Invalid extends native.PDFObject {
    sizeInBytes() { return 4; }
    copyBytesInto(buffer, offset) { buffer.set(Buffer.from('bad!'), offset); return 4; }
  }
  stream.dict.set(native.PDFName.of('Broken'), new Invalid());
  stream.contents[0] = 88;
  await assert.rejects(document.save());
  assert.deepEqual(rawSave(document), original);
  assert.equal(document.context.lookup(selected), stream);
  stream.dict.delete(native.PDFName.of('Broken'));
  const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
  assert.equal(parsed.context.lookup(input.raw).contents[0], 88);
});
