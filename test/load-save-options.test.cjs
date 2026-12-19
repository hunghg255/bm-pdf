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
      const saved = Buffer.from(await ours.save({ useObjectStreams: false })).toString('latin1');
      assert.equal(saved.includes('9007199254740991'), capNumbers);
      assert.ok(saved.includes('(99999999999999999999)'), 'strings are not numbers');
      const reloaded = await upstream.PDFDocument.load(Buffer.from(saved, 'latin1'));
      assert.equal(reloaded.getPage(0).getWidth(), capNumbers ? Number.MAX_SAFE_INTEGER : 1e20);
    }
  } finally {
    console.warn = warn;
  }
});

test('save() Flate-compresses drawn page content unless compress: false; the decoded content is unchanged', async () => {
  const build = async () => {
    const document = await native.PDFDocument.load(fixture('normal.pdf'), { updateMetadata: false });
    const font = await document.embedFont(native.StandardFonts.Helvetica);
    for (const page of document.getPages()) {
      for (let line = 0; line < 60; line++) page.drawText(`Line ${line}: compressed content`, { x: 40, y: 760 - line * 12, size: 9, font });
      page.drawRectangle({ x: 10, y: 10, width: 50, height: 20, color: native.rgb(1, 0, 0), opacity: 0.5 });
    }
    const added = document.addPage();
    for (let index = 0; index < 4000; index++) added.drawLine({ start: { x: index % 600, y: index % 800 }, end: { x: (index * 7) % 600, y: (index * 3) % 800 } });
    return document;
  };
  const contentsOf = async bytes => {
    const document = await upstream.PDFDocument.load(bytes);
    return document.getPages().map(page => {
      const contents = page.node.Contents();
      const streams = contents instanceof upstream.PDFArray ? contents.asArray().map(ref => document.context.lookup(ref)) : [contents];
      return streams.map(stream => Buffer.from(upstream.decodePDFRawStream(stream).decode()).toString('latin1')).join('');
    });
  };
  const plain = await (await build()).save({ compress: false });
  for (const options of [{}, { compress: true }, { compress: true, useObjectStreams: true }, { compress: true, useObjectStreams: false }]) {
    const compressed = await (await build()).save(options);
    assert.ok(compressed.length < plain.length / 2, `${JSON.stringify(options)}: ${compressed.length} vs ${plain.length}`);
    assert.deepEqual(await contentsOf(compressed), await contentsOf(plain));
    const text = Buffer.from(compressed).toString('latin1');
    assert.ok(/\/Filter \/FlateDecode/.test(text));
  }
  assert.equal((await native.PDFDocument.create()).getPageCount(), 0);
  const base64 = await (await build()).saveAsBase64();
  assert.ok(Buffer.from(base64, 'base64').length < plain.length / 2);
});

test('saving without object streams sets the trailer /Size from the objects written, as upstream', async () => {
  // A source with object streams has numbers for its containers and xref
  // stream that are not written again. Counting them made /Size too large,
  // and incremental writers that keep it (digitorus/pdfsign) then appended
  // objects that readers dropped.
  const source = await upstream.PDFDocument.create();
  for (let index = 0; index < 3; index++) source.addPage();
  const bytes = await source.save({ useObjectStreams: true });
  const trailerSize = saved => {
    const text = Buffer.from(saved).toString('latin1');
    const size = Number([...text.matchAll(/\/Size (\d+)/g)].pop()[1]);
    const largest = Math.max(...[...text.matchAll(/^(\d+) 0 obj/gm)].map(match => Number(match[1])));
    return { size, largest };
  };
  for (const L of [upstream, native]) {
    const document = await L.PDFDocument.load(bytes);
    document.getPage(0).node.set(L.PDFName.of('X'), L.PDFNumber.of(1));
    const { size, largest } = trailerSize(await document.save({ useObjectStreams: false }));
    assert.equal(size, largest + 1, L === native ? 'native' : 'upstream');
  }
});
