'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const upstream = require('pdf-lib');
const { rewritePdf } = require('../lib/native/binding');

function classicPdf(bodies, trailer = '/Root 1 0 R') {
  let source = '%PDF-1.7\n';
  const offsets = [];
  for (let index = 0; index < bodies.length; index++) {
    offsets.push(Buffer.byteLength(source, 'latin1'));
    source += `${index + 1} 0 obj\n${bodies[index]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(source, 'latin1');
  source += `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`;
  source += offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  source += `trailer\n<< /Size ${bodies.length + 1} ${trailer} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(source, 'latin1');
}

const catalog = '<< /Type /Catalog /Pages 2 0 R >>';
const emptyPages = '<< /Type /Pages /Count 0 /Kids [] >>';

test('native graph rewrite preserves upstream compressed content, forms, attachments and unknown dictionaries', async () => {
  const original = await upstream.PDFDocument.create();
  original.addPage([300, 400]).drawText('Original compressed stream');
  original.getForm().createTextField('customer').setText('Alice');
  await original.attach(Uint8Array.from([0, 1, 255, 13, 10]), 'binary.dat');
  original.setTitle('Tiếng Việt 📄');
  original.catalog.set(upstream.PDFName.of('Private Key'), original.context.obj({ Secret: 'retain me', Ref: original.getPage(0).ref }));
  const input = await original.save({ useObjectStreams: false });
  const bytes = rewritePdf(input);
  const reopened = await upstream.PDFDocument.load(bytes);
  assert.equal(reopened.getTitle(), 'Tiếng Việt 📄');
  assert.equal(reopened.getPageCount(), 1);
  assert.equal(reopened.getForm().getTextField('customer').getText(), 'Alice');
  assert.equal(reopened.catalog.lookup(upstream.PDFName.of('Private Key')).lookup(upstream.PDFName.of('Secret')).toString(), '/retain#20me');
  const streams = document => document.context.enumerateIndirectObjects()
    .filter(([, object]) => object instanceof upstream.PDFRawStream)
    .map(([ref, object]) => [ref.toString(), Buffer.from(object.getContents()).toString('hex')]);
  assert.deepEqual(streams(reopened), streams(await upstream.PDFDocument.load(input)));
  const twice = await upstream.PDFDocument.load(rewritePdf(bytes));
  assert.equal(twice.getForm().getTextField('customer').getText(), 'Alice');
});

test('literal strings, escaped names, odd hex digits and nonzero generations survive rewrite', async () => {
  const input = classicPdf([
    '<< /Type /Catalog /Pages 2 0 R /A#20B (nested(one)\\050\\051\\101\\\r\nend) /Hex <ABC> >>',
    emptyPages,
  ]);
  const original = await upstream.PDFDocument.load(input);
  const reopened = await upstream.PDFDocument.load(rewritePdf(input));
  const originalLiteral = original.catalog.lookup(upstream.PDFName.of('A B'), upstream.PDFString);
  const rewrittenLiteral = reopened.catalog.lookup(upstream.PDFName.of('A B'), upstream.PDFString);
  assert.equal(rewrittenLiteral.asString(), originalLiteral.asString());
  assert.deepEqual(rewrittenLiteral.asBytes(), originalLiteral.asBytes());
  assert.deepEqual([...reopened.catalog.lookup(upstream.PDFName.of('Hex')).asBytes()], [0xab, 0xc0]);
  const generationPdf = input.toString('latin1').replace('1 0 obj', '1 7 obj').replace('/Root 1 0 R', '/Root 1 7 R').replace(/(\d{10}) 00000 n/, '$1 00007 n');
  const changed = await upstream.PDFDocument.load(rewritePdf(Buffer.from(generationPdf, 'latin1')));
  assert.equal(changed.catalog.get(upstream.PDFName.of('Type')).toString(), '/Catalog');
});

test('stream boundaries use indirect Length and preserve embedded endstream markers', async () => {
  const payload = 'abc\nendstream\nendobj\nxyz\x00\xff';
  const input = classicPdf([catalog, emptyPages, `<< /Length 4 0 R >>\nstream\n${payload}\nendstream`, String(payload.length)]);
  const reopened = await upstream.PDFDocument.load(rewritePdf(input));
  const stream = reopened.context.lookup(upstream.PDFRef.of(3));
  assert.equal(Buffer.from(stream.getContents()).toString('latin1'), payload);
});

test('incremental revisions use latest objects and retain free-entry tombstones', async () => {
  const input = classicPdf([catalog, emptyPages, '(old title)', '(deleted)'], '/Root 1 0 R /Info << /Title 3 0 R >>');
  const previous = /startxref\n(\d+)/.exec(input.toString('latin1'))[1];
  const newObject = `${input.toString('latin1')}3 0 obj\n(new title)\nendobj\n`;
  const update = `${newObject}xref\n3 2\n${String(input.length).padStart(10, '0')} 00000 n \n0000000000 00001 f \ntrailer\n<< /Size 5 /Prev ${previous} >>\nstartxref\n${newObject.length}\n%%EOF\n`;
  const output = rewritePdf(Buffer.from(update, 'latin1'));
  const reopened = await upstream.PDFDocument.load(output, { updateMetadata: false });
  assert.equal(reopened.context.lookup(upstream.PDFRef.of(3)).decodeText(), 'new title');
  assert.equal(reopened.context.lookup(upstream.PDFRef.of(4)), undefined);
  assert.doesNotMatch(output.toString('latin1'), /\(old title\)|\/Prev/);
});

// Loading falls back to rebuilding the object table by scanning the file when
// the cross-reference data is unusable, so malformed inputs load or fail as in
// pdf-lib's sequential parser, and never crash.
async function loadOutcome(bytes) {
  let native;
  let reference;
  try { native = { pages: (await (await upstream.PDFDocument.load(rewritePdf(bytes))).getPageCount()) }; } catch (error) { native = 'throws'; }
  const warn = console.warn;
  const log = console.log;
  console.warn = console.log = () => {};
  try { reference = { pages: (await upstream.PDFDocument.load(bytes)).getPageCount() }; } catch (error) { reference = 'throws'; } finally { console.warn = warn; console.log = log; }
  return [native, reference];
}

test('malformed xrefs, stream lengths, encryption and recursion load or fail like upstream without a crash', async () => {
  const cases = [
    Buffer.from('not a PDF'),
    Buffer.from('%PDF-1.7\nstartxref\n999999999\n%%EOF'),
    classicPdf([catalog, emptyPages, '<< /Length 999999999 >>\nstream\nshort\nendstream']),
    classicPdf([catalog, emptyPages, '<< /Length 3 0 R >>\nstream\nx\nendstream']),
    classicPdf([catalog, emptyPages], '/Root 1 0 R /Encrypt <<>>'),
    classicPdf([catalog, emptyPages, '['.repeat(130) + '0' + ']'.repeat(130)]),
    classicPdf([catalog, emptyPages, '(unterminated']),
  ];
  const outcomes = [];
  for (const bytes of cases) {
    const [native, reference] = await loadOutcome(bytes);
    assert.deepEqual(native, reference);
    outcomes.push(native);
  }
  assert.deepEqual(outcomes, ['throws', 'throws', { pages: 0 }, { pages: 0 }, 'throws', { pages: 0 }, { pages: 0 }]);
  assert.throws(() => rewritePdf(cases[4]), error => error.code === 'EncryptedPdf');
  const valid = classicPdf([catalog, emptyPages]);
  const endOfObjects = valid.indexOf(Buffer.from('xref'));
  for (let length = 0; length <= endOfObjects; length++) {
    const [native, reference] = await loadOutcome(valid.subarray(0, length));
    assert.deepEqual(native, reference, `truncated at ${length}`);
  }
  const offset = valid.length;
  const cycle = Buffer.concat([valid, Buffer.from(`xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Root 1 0 R /Prev ${offset} >>\nstartxref\n${offset}\n%%EOF\n`)]);
  assert.deepEqual(await loadOutcome(cycle), [{ pages: 0 }, { pages: 0 }]);
});

test('default upstream xref and object streams are expanded into a readable graph', async () => {
  const original = await upstream.PDFDocument.create();
  original.addPage();
  const input = await original.save();
  const reopened = await upstream.PDFDocument.load(rewritePdf(input));
  assert.equal(reopened.getPageCount(), 1);
});
