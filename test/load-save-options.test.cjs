'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const upstream = require('pdf-lib');
const native = require('..');

const fixture = name => readFileSync(path.join(__dirname, 'fixtures', 'pdfs', name));

async function outcome(run) {
  try { return { value: await run() }; } catch (error) { return { error: [error.constructor === TypeError ? 'TypeError' : 'Error', error.message] }; }
}

test('ignoreEncryption loads encrypted files, reports isEncrypted and keeps the encryption on save', async () => {
  const bytes = fixture('encrypted_old.pdf');
  for (const L of [upstream, native]) {
    await assert.rejects(L.PDFDocument.load(bytes), error => error.message.startsWith('Input document to `PDFDocument.load` is encrypted'));
    const document = await L.PDFDocument.load(bytes, { ignoreEncryption: true });
    assert.equal(document.isEncrypted, true);
    assert.equal(document.getPageCount(), 1);
    assert.deepEqual(document.getPage(0).getSize(), { width: 612, height: 792 });
    for (const useObjectStreams of [false, true]) {
      const saved = await document.save({ useObjectStreams });
      await assert.rejects(upstream.PDFDocument.load(saved), /encrypted/);
      const reloaded = await upstream.PDFDocument.load(saved, { ignoreEncryption: true });
      assert.equal(reloaded.isEncrypted, true);
      assert.equal(reloaded.getPageCount(), 1);
    }
  }
  assert.equal((await native.PDFDocument.load(fixture('normal.pdf'))).isEncrypted, false);
  assert.equal((await native.PDFDocument.create()).isEncrypted, false);
});

test('load option validation matches upstream messages', async () => {
  const bytes = await (await upstream.PDFDocument.create()).save();
  for (const options of [{ ignoreEncryption: 'yes' }, { parseSpeed: 'fast' }, { throwOnInvalidObject: 1 }, { ignoreEncryption: null }]) {
    assert.deepEqual(await outcome(() => native.PDFDocument.load(bytes, options)), await outcome(() => upstream.PDFDocument.load(bytes, options)), JSON.stringify(options));
  }
  for (const parseSpeed of [upstream.ParseSpeeds.Fastest, upstream.ParseSpeeds.Slow, 1]) {
    assert.equal((await native.PDFDocument.load(bytes, { parseSpeed, throwOnInvalidObject: false, capNumbers: false })).getPageCount(), 1);
  }
});

test('updateMetadata keeps existing Creator/CreationDate entries it cannot or need not parse', async () => {
  for (const L of [upstream, native]) {
    const source = await L.PDFDocument.create({ updateMetadata: false });
    source.addPage();
    source.setCreator('');
    const loaded = await L.PDFDocument.load(await source.save());
    assert.equal(loaded.getCreator(), '');
    assert.equal(loaded.getProducer(), 'pdf-lib (https://github.com/Hopding/pdf-lib)');
  }
});

test('useObjectStreams writes object and cross-reference streams readable by both engines', async () => {
  for (const name of ['normal.pdf', 'with_update_sections.pdf', 'with_combed_fields.pdf']) {
    const document = await native.PDFDocument.load(fixture(name));
    const page = document.addPage([300, 200]);
    page.drawText('object streams', { font: await document.embedFont(native.StandardFonts.Helvetica), x: 20, y: 100 });
    document.setTitle('Packed é');
    const classic = await document.save({ useObjectStreams: false });
    const packed = await document.save({ useObjectStreams: true, objectsPerTick: 10 });
    const text = Buffer.from(packed).toString('latin1');
    assert.match(text, /\/Type \/ObjStm/);
    assert.match(text, /\/Type \/XRef/);
    assert.doesNotMatch(text, /\ntrailer\n/);
    assert.ok(packed.length < classic.length, name);
    for (const L of [upstream, native]) {
      const reference = await L.PDFDocument.load(classic, { updateMetadata: false });
      const reloaded = await L.PDFDocument.load(packed, { updateMetadata: false });
      assert.equal(reloaded.getPageCount(), reference.getPageCount(), name);
      assert.equal(reloaded.getTitle(), 'Packed é');
      assert.deepEqual(reloaded.getPages().map(p => p.getSize()), reference.getPages().map(p => p.getSize()));
      assert.equal(reloaded.getForm().getFields().length, reference.getForm().getFields().length);
    }
    // Re-saving the packed output round-trips through both writers.
    const again = await (await native.PDFDocument.load(packed)).save({ useObjectStreams: true });
    assert.equal((await upstream.PDFDocument.load(again)).getPageCount(), document.getPageCount());
  }
});

const upstreamPdfs = path.join(__dirname, '..', 'reference', 'pdf-lib', 'assets', 'pdfs');

test('throwOnInvalidObject rejects the same files as pdf-lib, at the same offset', { skip: !require('node:fs').existsSync(upstreamPdfs) && 'needs reference/pdf-lib' }, async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (const name of require('node:fs').readdirSync(upstreamPdfs).filter(file => file.endsWith('.pdf'))) {
      const bytes = readFileSync(path.join(upstreamPdfs, name));
      const offsetOf = async L => {
        try {
          await L.PDFDocument.load(bytes, { throwOnInvalidObject: true, ignoreEncryption: true, updateMetadata: false });
          return null;
        } catch (error) {
          const match = /^Trying to parse invalid object: (\{.*\})\)$/.exec(error.message);
          return match ? JSON.parse(match[1]).offset : `other: ${error.message}`;
        }
      };
      assert.equal(await offsetOf(native), await offsetOf(upstream), name);
    }
  } finally {
    console.warn = warn;
  }
});

test('capNumbers reads and saves numbers above Number.MAX_SAFE_INTEGER as that value, like pdf-lib', async () => {
  const bytes = Buffer.from([
    '%PDF-1.4',
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99999999999999999999 792] /Note (99999999999999999999) >>\nendobj',
    'trailer\n<< /Root 1 0 R >>',
    '',
  ].join('\n'));
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (const capNumbers of [false, true]) {
      const ours = await native.PDFDocument.load(bytes, { capNumbers });
      const theirs = await upstream.PDFDocument.load(bytes, { capNumbers });
      assert.equal(ours.getPage(0).getWidth(), theirs.getPage(0).getWidth());
      const saved = Buffer.from(await ours.save()).toString('latin1');
      assert.equal(saved.includes('9007199254740991'), capNumbers);
      assert.ok(saved.includes('(99999999999999999999)'), 'strings are not numbers');
      const reloaded = await upstream.PDFDocument.load(Buffer.from(saved, 'latin1'));
      assert.equal(reloaded.getPage(0).getWidth(), capNumbers ? Number.MAX_SAFE_INTEGER : 1e20);
    }
  } finally {
    console.warn = warn;
  }
});
