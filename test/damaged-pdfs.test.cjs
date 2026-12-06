'use strict';
// Damaged files: bm-pdf reads what it can, as pdf-lib (and PDF viewers) do,
// and never crashes. Hand-made files cover each repair; a seeded mutation
// run over pdf-lib's test files checks that every failure is a plain Error
// with a `code` and every success saves a file pdf-lib can read.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const upstream = require('pdf-lib');
const native = require('..');

// A classic-xref PDF from `objects` (object number -> body, bytes or string).
function buildPdf(objects, trailer = '/Root 1 0 R') {
  const parts = [Buffer.from('%PDF-1.7\n')];
  const offsets = {};
  let length = parts[0].length;
  const numbers = Object.keys(objects).map(Number).sort((a, b) => a - b);
  for (const number of numbers) {
    offsets[number] = length;
    const body = Buffer.concat([Buffer.from(`${number} 0 obj\n`), Buffer.from(objects[number]), Buffer.from('\nendobj\n')]);
    parts.push(body);
    length += body.length;
  }
  const size = numbers[numbers.length - 1] + 1;
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let number = 1; number < size; number++) xref += offsets[number] === undefined ? '0000000000 65535 f \n' : `${String(offsets[number]).padStart(10, '0')} 00000 n \n`;
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${size} ${trailer} >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(parts);
}

const catalog = '<< /Type /Catalog /Pages 2 0 R >>';

// A PDF 1.5 file: catalog (1) and page tree (2) in object stream 4, the page
// (3) as a plain object, and a cross-reference stream (5).
function objectStreamPdf(header, compressed) {
  const parts = [Buffer.from('%PDF-1.5\n')];
  let length = parts[0].length;
  const offsets = {};
  const add = (number, body) => {
    offsets[number] = length;
    const bytes = Buffer.concat([Buffer.from(`${number} 0 obj\n`), body, Buffer.from('\nendobj\n')]);
    parts.push(bytes);
    length += bytes.length;
  };
  add(3, Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>'));
  add(4, Buffer.concat([Buffer.from(`<< /Type /ObjStm /N 2 /First ${header.length} /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`), compressed, Buffer.from('\nendstream')]));
  offsets[5] = length;
  const rows = [[0, 0, 65535], [2, 4, 0], [2, 4, 1], [1, offsets[3], 0], [1, offsets[4], 0], [1, offsets[5], 0]];
  const table = Buffer.alloc(rows.length * 5);
  rows.forEach(([type, field, index], row) => { table.writeUInt8(type, row * 5); table.writeUInt16BE(field, row * 5 + 1); table.writeUInt16BE(index, row * 5 + 3); });
  add(5, Buffer.concat([Buffer.from(`<< /Type /XRef /Size 6 /W [1 2 2] /Root 1 0 R /Length ${table.length} >>\nstream\n`), table, Buffer.from('\nendstream')]));
  parts.push(Buffer.from(`startxref\n${offsets[5]}\n%%EOF\n`));
  return Buffer.concat(parts);
}

async function roundTrip(bytes) {
  const document = await native.PDFDocument.load(bytes, { updateMetadata: false });
  for (const page of document.getPages()) page.drawText('edited', { x: 10, y: 10, size: 8 });
  const saved = await document.save();
  const reopened = await upstream.PDFDocument.load(saved, { updateMetadata: false });
  return { document, reopened };
}

test('a page without a MediaBox reads as US Letter', async () => {
  const bytes = buildPdf({ 1: catalog, 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 3: '<< /Type /Page /Parent 2 0 R >>' });
  const { document, reopened } = await roundTrip(bytes);
  assert.deepEqual(document.getPage(0).getSize(), { width: 612, height: 792 });
  assert.equal(reopened.getPageCount(), 1);
});

test('an unreadable or malformed page tree kid is left out, as in pdf-lib', async () => {
  const bytes = buildPdf({
    1: catalog,
    2: '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R 9 0 R] /Count 4 /MediaBox [0 0 200 300] >>',
    3: '<< /Type /Page /Parent 2 0 R >>',
    4: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 >> ]', // cannot be parsed
    5: '<< /Parent 2 0 R >>', // no /Type
  });
  const { document, reopened } = await roundTrip(bytes);
  assert.equal(document.getPageCount(), 1);
  assert.deepEqual(document.getPage(0).getSize(), { width: 200, height: 300 });
  assert.equal(reopened.getPageCount(), 1);
  assert.equal((await upstream.PDFDocument.load(bytes, { updateMetadata: false })).getPageCount(), 1);
});

test('unusable Rotate and page boxes are ignored', async () => {
  const bytes = buildPdf({
    1: catalog,
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 500] /Rotate 45 /CropBox [0 0 /x 5] /TrimBox (box) >>',
  });
  const { document } = await roundTrip(bytes);
  const page = document.getPage(0);
  assert.equal(page.getRotation().angle, 0);
  assert.deepEqual(page.getCropBox(), { x: 0, y: 0, width: 400, height: 500 });
  assert.deepEqual(page.getTrimBox(), { x: 0, y: 0, width: 400, height: 500 });
});

test('hex strings skip whitespace and characters that are not hex digits, as pdf.js does', async () => {
  const bytes = buildPdf({
    1: catalog,
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>',
    4: '<< /Title <48 65 zz 6C 6C 6F> >>',
  }, '/Root 1 0 R /Info 4 0 R');
  const ours = await native.PDFDocument.load(bytes, { updateMetadata: false });
  // pdf.js reads this as "Hello" too; pdf-lib 1.17.1 pairs the digits with the
  // spaces between them and reads garbage, even without the "zz".
  assert.equal(ours.getTitle(), 'Hello');
});

test('an object stream with a wrong checksum or damaged end still yields the objects before the damage', async () => {
  const objects = `${catalog} << /Type /Pages /Kids [3 0 R] /Count 1 >>`;
  const header = `1 0 2 ${objects.indexOf('<< /Type /Pages')} `;
  const body = header + objects;
  const compressed = zlib.deflateSync(Buffer.from(body));
  const badChecksum = Buffer.from(compressed);
  badChecksum.writeUInt32BE((badChecksum.readUInt32BE(badChecksum.length - 4) ^ 0xffffffff) >>> 0, badChecksum.length - 4);
  const truncated = compressed.subarray(0, compressed.length - 4);
  for (const [label, data] of [['intact', compressed], ['wrong checksum', badChecksum], ['no checksum', truncated]]) {
    const bytes = objectStreamPdf(header, data);
    const document = await native.PDFDocument.load(bytes, { updateMetadata: false });
    assert.equal(document.getPageCount(), 1, label);
    assert.equal((await upstream.PDFDocument.load(await document.save(), { updateMetadata: false })).getPageCount(), 1, label);
  }
});

test('drawing on a page whose Contents is missing or unreadable still saves', async () => {
  for (const contents of ['8 0 R', '6 0 R']) {
    const bytes = buildPdf({
      1: catalog,
      2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents ${contents} >>`,
      6: '<< /Length 5 /Filter [ >>',
    });
    const { reopened } = await roundTrip(bytes);
    assert.equal(reopened.getPageCount(), 1, contents);
  }
});

const pdfs = path.join(__dirname, '..', 'reference', 'pdf-lib', 'assets', 'pdfs');

test('mutated files never crash: every failure is an Error with a code, every success saves a readable file', { skip: !fs.existsSync(pdfs) && 'needs reference/pdf-lib', timeout: 300000 }, async () => {
  const files = fs.readdirSync(pdfs).filter(name => name.endsWith('.pdf')).sort()
    .map(name => [name, fs.readFileSync(path.join(pdfs, name))]).filter(([, bytes]) => bytes.length < 1e6);
  let seed = 20261206;
  const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const tokens = ['obj', 'endobj', 'stream', 'endstream', 'xref', 'trailer', '<<', '>>', '[', ']', '/Length 999999', 'R', '99999 0 R', '-1', '1e308', '<zz>'];
  const outcomes = { loaded: 0, failed: 0 };
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (let iteration = 0; iteration < 600; iteration++) {
      const [name, original] = files[Math.floor(random() * files.length)];
      let bytes = Buffer.from(original);
      const mode = Math.floor(random() * 4);
      if (mode === 0) for (let count = 1 + random() * 20; count > 0; count--) bytes[Math.floor(random() * bytes.length)] = Math.floor(random() * 256);
      else if (mode === 1) bytes = bytes.subarray(0, Math.floor(random() * bytes.length));
      else if (mode === 2) { const start = Math.floor(random() * bytes.length); bytes.fill(0x20, start, Math.min(bytes.length, start + Math.floor(random() * 2000))); }
      else Buffer.from(tokens[Math.floor(random() * tokens.length)]).copy(bytes, Math.floor(random() * (bytes.length - 10)));
      const label = `${name} (iteration ${iteration}, mode ${mode})`;
      let saved;
      try {
        const document = await native.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
        const page = document.getPageCount() > 0 ? document.getPage(0) : document.addPage();
        page.drawText('x');
        saved = await document.save();
      } catch (error) {
        assert.ok(error instanceof Error, `${label}: threw a non-Error`);
        assert.equal(typeof error.code, 'string', `${label}: ${error.message}`);
        outcomes.failed++;
        continue;
      }
      await upstream.PDFDocument.load(saved, { ignoreEncryption: true, updateMetadata: false });
      outcomes.loaded++;
    }
  } finally {
    console.warn = warn;
  }
  assert.ok(outcomes.loaded > 300, JSON.stringify(outcomes));
});
