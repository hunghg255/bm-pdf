'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');

function copyReport(object) {
  const size = object.sizeInBytes();
  const targets = [];
  for (const offset of [-2, 0, 3]) for (const length of [0, 5, size + 7]) {
    const typed = new Uint8Array(length).fill(88);
    const array = new Array(length).fill(88);
    const first = object.copyBytesInto(typed, offset);
    const second = object.copyBytesInto(array, offset);
    targets.push([offset, length, first, Array.from(typed), second, Object.entries(array)]);
  }
  return [object.toString(), size, targets];
}

test('header and startxref trailer preserve source UTF16, version/offset strings and partial-target writes', () => {
  for (const [major, minor] of [[1, 7], [2, 0], ['01', '004'], ['\ud800\u0101', '\ud83d\udcc4'], [Infinity, NaN]]) {
    assert.deepEqual(copyReport(native.PDFHeader.forVersion(major, minor)), copyReport(upstream.PDFHeader.forVersion(major, minor)));
  }
  for (const offset of [0, -1, 123456, 1e100, 'x\ud800\u0101', Symbol('offset')]) {
    assert.deepEqual(copyReport(native.PDFTrailer.forLastCrossRefSectionOffset(offset)), copyReport(upstream.PDFTrailer.forLastCrossRefSectionOffset(offset)));
  }
  const large = '\u0101'.repeat(100000);
  assert.equal(native.PDFHeader.forVersion(large, 0).toString(), upstream.PDFHeader.forVersion(large, 0).toString());
});

test('trailer dictionaries retain live object identity and raw child serialization instead of diagnostics', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    const dict = context.obj({ Size: 8, Root: implementation.PDFRef.of(1), Private: implementation.PDFString.of('caf\u00e9\u0101'), ID: [] });
    const trailer = implementation.PDFTrailerDict.of(dict);
    assert.equal(trailer.dict, dict);
    const first = copyReport(trailer);
    dict.lookup(implementation.PDFName.of('ID'), implementation.PDFArray).push(implementation.PDFHexString.of('ABC'));
    reports.push([first, copyReport(trailer)]);
  }
  assert.deepEqual(reports[1], reports[0]);
});

function sectionReport(section) {
  const target = new Uint8Array(500).fill(88);
  const subsections = section.copySubsectionsIntoBuffer(section.subsections, target, 2);
  const entries = new Uint8Array(500).fill(88);
  const count = section.subsections.length ? section.copyEntriesIntoBuffer(section.subsections[0], entries, 1) : 0;
  return [copyReport(section), section.chunkIdx, section.chunkLength, section.subsections.map(range => range.map(entry => [entry.ref.toString(), entry.offset, entry.deleted])), subsections, Array.from(target), count, Array.from(entries)];
}

test('cross-reference sections match source free/live entries, sparse chunks, duplicate and unsorted insertion', () => {
  for (const empty of [false, true]) {
    const reports = [];
    for (const implementation of [upstream, native]) {
      const section = empty ? implementation.PDFCrossRefSection.createEmpty() : implementation.PDFCrossRefSection.create();
      const stages = [sectionReport(section)];
      for (const [id, generation, offset, deleted] of [[1, 0, 17, false], [2, 3, 5, true], [7, 1, 245, false], [8, 0, 999, false], [8, 4, 15, true], [4, 0, 20, false]]) {
        section[deleted ? 'addDeletedEntry' : 'addEntry'](implementation.PDFRef.of(id, generation), offset);
        stages.push(sectionReport(section));
      }
      reports.push(stages);
    }
    assert.deepEqual(reports[1], reports[0]);
  }
});

test('over-width xref fields retain source fixed-size accounting and reported copy lengths', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const section = implementation.PDFCrossRefSection.create();
    section.addEntry(implementation.PDFRef.of(1, 1234567), 1234567890123);
    section.addEntry(implementation.PDFRef.of(5, 0), -12);
    section.addDeletedEntry(implementation.PDFRef.of(6, 1), 'free\ud800\u0101');
    assert.notEqual(section.toString().length, section.sizeInBytes());
    reports.push(sectionReport(section));
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('header/trailer constructor coercion occurs once while xref fields remain dynamically formatted', () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const hints = [];
    let value = 'first';
    const version = { [Symbol.toPrimitive](hint) { hints.push(hint); return value; } };
    const header = implementation.PDFHeader.forVersion(version, version);
    const trailer = implementation.PDFTrailer.forLastCrossRefSectionOffset(version);
    value = 'second';
    const section = implementation.PDFCrossRefSection.createEmpty();
    section.addEntry(implementation.PDFRef.of(1), version);
    const first = section.toString();
    value = 'third';
    reports.push([header.toString(), trailer.toString(), first, section.toString(), hints]);
  }
  assert.deepEqual(reports[1], reports[0]);
});

function serialized(object) {
  const buffer = Buffer.alloc(object.sizeInBytes());
  assert.equal(object.copyBytesInto(buffer, 0), buffer.length);
  return buffer;
}

function fixture(implementation, major = 1, minor = 4) {
  const context = implementation.PDFContext.create();
  const ref = (id, generation = 0) => implementation.PDFRef.of(id, generation);
  const parts = [serialized(implementation.PDFHeader.forVersion(major, minor)), Buffer.from('\n\n')];
  const xref = implementation.PDFCrossRefSection.createEmpty();
  xref.addDeletedEntry(ref(0, 65535), 5);
  let offset = parts.reduce((sum, part) => sum + part.length, 0);
  const objects = [
    [ref(1), context.obj({ Type: 'Catalog', Pages: ref(2) })],
    [ref(2), context.obj({ Type: 'Pages', Count: 1, Kids: [ref(3)] })],
    [ref(3), context.obj({ Type: 'Page', Parent: ref(2), MediaBox: [0, 0, 100, 100], Resources: {}, Contents: ref(4, 2) })],
    [ref(4, 2), context.stream('0 0 20 20 re f')],
    [ref(7), context.obj({ Title: implementation.PDFHexString.fromText('Writer structures') })],
  ];
  for (const [reference, object] of objects) {
    if (reference.objectNumber === 7) xref.addDeletedEntry(ref(5, 1), 0);
    xref.addEntry(reference, offset);
    const body = Buffer.concat([Buffer.from(`${reference.objectNumber} ${reference.generationNumber} obj\n`), serialized(object), Buffer.from('\nendobj\n\n')]);
    parts.push(body);
    offset += body.length;
  }
  parts.push(serialized(xref), Buffer.from('\n'), serialized(implementation.PDFTrailerDict.of(context.obj({ Size: 8, Root: ref(1), Info: ref(7) }))), Buffer.from('\n\n'), serialized(implementation.PDFTrailer.forLastCrossRefSectionOffset(offset)));
  return Buffer.concat(parts);
}

test('public document structures assemble byte-identical valid sparse-xref PDFs readable by both engines', async () => {
  mkdirSync('test-output', { recursive: true });
  const expected = fixture(upstream);
  const actual = fixture(native);
  assert.deepEqual(actual, expected);
  for (const [label, bytes] of [['upstream', expected], ['native', actual]]) {
    writeFileSync(`test-output/document-structures-${label}.pdf`, bytes);
    for (const implementation of [upstream, native]) {
      const document = await implementation.PDFDocument.load(bytes, { updateMetadata: false });
      assert.equal(document.getPageCount(), 1);
      assert.equal(document.getTitle(), 'Writer structures');
      assert.equal(document.context.header.toString(), implementation.PDFHeader.forVersion(1, 4).toString());
    }
  }
});

test('standalone/create/load context headers preserve source values and remain separate from save version selection', async () => {
  for (const implementation of [upstream, native]) {
    const context = implementation.PDFContext.create();
    assert.ok(context.header instanceof implementation.PDFHeader);
    assert.deepEqual(context.trailerInfo, {});
    const created = await implementation.PDFDocument.create({ updateMetadata: false });
    assert.equal(created.context.header.toString(), implementation.PDFHeader.forVersion(1, 7).toString());
    for (const [major, minor] of [[1, 4], [2, 0], ['001', '004']]) {
      const document = await implementation.PDFDocument.load(fixture(upstream, major, minor), { updateMetadata: false });
      assert.equal(document.context.header.toString(), implementation.PDFHeader.forVersion(parseInt(major, 10), parseInt(minor, 10)).toString());
      const replacement = implementation.PDFHeader.forVersion(9, 9);
      document.context.header = replacement;
      const saved = await document.save({ useObjectStreams: false });
      assert.equal(Buffer.from(saved).subarray(0, 8).toString(), '%PDF-1.7');
      assert.equal(document.context.header, replacement);
    }
  }
});

test('both loaders reject incomplete/non-numeric headers rather than exposing a fake default version', async () => {
  for (const [major, minor] of [['a', 7], [1, ''], ['', 4]]) {
    const bytes = fixture(upstream, major, minor);
    for (const implementation of [upstream, native]) await assert.rejects(implementation.PDFDocument.load(bytes, { updateMetadata: false }));
  }
});
