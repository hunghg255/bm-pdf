'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const { Readable } = require('node:stream');
const upstream = require('pdf-lib');
const native = require('..');
const { provider } = require('./custom-font-provider.cjs');

const name = value => upstream.PDFName.of(value);
const customFonts = document => document.context.enumerateIndirectObjects().filter(([, value]) => value instanceof upstream.PDFDict && value.get(name('Subtype'))?.toString() === '/Type0');

function details(document) {
  return customFonts(document).map(([, value]) => {
    const descendant = value.lookup(name('DescendantFonts'), upstream.PDFArray).lookup(0, upstream.PDFDict);
    const descriptor = descendant.lookup(name('FontDescriptor'), upstream.PDFDict);
    const program = descriptor.lookup(name(descriptor.has(name('FontFile3')) ? 'FontFile3' : 'FontFile2'), upstream.PDFRawStream);
    const properties = Object.fromEntries(['Flags', 'Ascent', 'Descent', 'CapHeight', 'XHeight', 'ItalicAngle', 'FontBBox'].map(key => [key, descriptor.lookup(name(key)).toString()]));
    return { subtype: descendant.lookup(name('Subtype')).toString(), widths: descendant.lookup(name('W')).toString(), properties, program: Buffer.from(upstream.decodePDFRawStream(program).decode()) };
  });
}

test('registered provider full TTF/CFF encoding, metrics and CID dictionaries match upstream contract', async () => {
  for (const kind of ['ttf', 'cff']) {
    const outputs = [];
    const metrics = [];
    for (const implementation of [upstream, native]) {
      const { kit, data } = provider(kind);
      const document = await implementation.PDFDocument.create();
      document.registerFontkit(kit);
      const font = await document.embedFont(data, { customName: 'Custom /Font Ω' });
      const measured = [];
      for (const text of ['AVATAR office', 'office', 'Tiếng Việt ΩЖ', 'Hello font', 'ABBA', 'fi', 'ffi']) {
        measured.push([font.encodeText(text).toString(), font.widthOfTextAtSize(text, 17)]);
      }
      measured.push(font.heightAtSize(19), font.heightAtSize(19, { descender: false }), font.sizeAtHeight(20), font.getCharacterSet());
      metrics.push(measured);
      const page = document.addPage();
      page.setFont(font);
      page.drawText('AVATAR office\nTiếng Việt ΩЖ', { size: 18, maxWidth: 100 });
      const parsed = await upstream.PDFDocument.load(await document.save());
      outputs.push(details(parsed));
      assert.equal(outputs.at(-1).length, 1);
    }
    assert.deepEqual(metrics[1], metrics[0]);
    assert.deepEqual(outputs[1], outputs[0]);
  }
});

test('provider shaping features and subset remapping survive successive embed/save updates', async () => {
  for (const kind of ['ttf', 'cff']) {
    const outputs = [];
    for (const implementation of [upstream, native]) {
      const { kit, data } = provider(kind);
      const document = await implementation.PDFDocument.create();
      document.registerFontkit(kit);
      const full = await document.embedFont(data, { features: { liga: false } });
      assert.equal(full.encodeText('office').toString(), upstream.PDFHexString.of(provider(kind).font.layout('office', { liga: false }).glyphs.map(glyph => glyph.id.toString(16).padStart(4, '0')).join('').toUpperCase()).toString());
      const font = await document.embedFont(data, { subset: true });
      const page = document.addPage();
      page.drawText('office', { font });
      await font.embed();
      const first = await upstream.PDFDocument.load(await document.save());
      const firstSize = details(first)[1].program.length;
      page.drawText('office AVATAR', { font, y: 50 });
      const parsed = await upstream.PDFDocument.load(await document.save());
      const values = details(parsed);
      assert.ok(values[1].program.length >= firstSize);
      assert.ok(values[1].program.length < data.length);
      outputs.push(values);
    }
    assert.deepEqual(outputs[1], outputs[0]);
  }
});

test('custom fonts own byte views and survive copying, foreign page embedding and load collisions', async () => {
  const { kit, data } = provider('ttf');
  const padded = Buffer.concat([Buffer.from('head'), Buffer.from(data), Buffer.from('tail')]);
  const source = await native.PDFDocument.create();
  source.registerFontkit(kit);
  const font = await source.embedFont(padded.subarray(4, padded.length - 4), { subset: true });
  padded.fill(0);
  source.addPage().drawText('office', { font });
  const copied = await source.copy();
  const target = await native.PDFDocument.create();
  const [embedded] = await target.embedPages(source.getPages());
  target.addPage().drawPage(embedded);
  const loaded = await native.PDFDocument.load(await copied.save());
  loaded.registerFontkit(kit);
  const second = await loaded.embedFont(data);
  loaded.getPage(0).drawText('AVATAR office', { font: second, y: 50 });
  for (const document of [copied, target, loaded]) assert.equal((await upstream.PDFDocument.load(await document.save())).getPageCount(), 1);
  assert.throws(() => target.getPage(0).drawText('office', { font }), /another document/);
});

test('registration, malformed metrics and subset stream failures are reported without native mutation', async () => {
  const document = await native.PDFDocument.create();
  document.addPage();
  const before = await document.save();
  await assert.rejects(document.embedFont(new Uint8Array([1, 2, 3])), /fontkit/);
  assert.throws(() => document.registerFontkit({}));
  const fixture = provider('ttf');
  document.registerFontkit({ create() { throw new Error('Invalid font input'); } });
  await assert.rejects(document.embedFont(fixture.data), /Invalid font input/);
  document.registerFontkit({ create() { return { ...fixture.font, unitsPerEm: 0 }; } });
  await assert.rejects(document.embedFont(fixture.data), /InvalidCustomFont/);
  assert.deepEqual(await document.save(), before);
  document.registerFontkit(fixture.kit);
  const font = await document.embedFont(fixture.data);
  const withFont = await document.save();
  assert.throws(() => document.getPage(0).drawText('office', { font, maxWidth: Infinity }));
  assert.deepEqual(await document.save(), withFont);
  let fail = true;
  const createSubset = fixture.font.createSubset.bind(fixture.font);
  fixture.font.createSubset = () => {
    const subset = createSubset();
    const encode = subset.encodeStream.bind(subset);
    subset.encodeStream = () => fail ? new Readable({ read() { this.destroy(new Error('Fixture subset failure')); } }) : encode();
    return subset;
  };
  const subsetFont = await document.embedFont(fixture.data, { subset: true });
  subsetFont.encodeText('office');
  const staged = document._native.save();
  assert.throws(() => document.getPage(0).drawText('office AVATAR', { font: subsetFont, opacity: 2 }));
  await assert.rejects(subsetFont.embed(), /Fixture subset failure/);
  assert.deepEqual(document._native.save(), staged);
  fail = false;
  await subsetFont.embed();
  await document.save();
});

test('custom font contract render fixtures cover full/subset TTF/CFF Unicode and ligatures', async () => {
  mkdirSync('test-output', { recursive: true });
  for (const kind of ['ttf', 'cff']) {
    for (const subset of [false, true]) {
      for (const [label, implementation] of [['native', native], ['upstream', upstream]]) {
        const { kit, data } = provider(kind);
        const document = await implementation.PDFDocument.create();
        document.registerFontkit(kit);
        const font = await document.embedFont(data, { subset });
        const page = document.addPage([400, 240]);
        page.drawText('AVATAR office', { font, size: 30, x: 20, y: 160, rotate: implementation.degrees(8), opacity: 0.8 });
        if (kind === 'ttf' && !subset) page.drawText('ΩЖ', { font, size: 28, x: 20, y: 90 });
        writeFileSync(`test-output/custom-${kind}-${subset ? 'subset' : 'full'}-${label}.pdf`, await document.save());
      }
    }
  }
});

test('overlapping subset embeds share serialization and include glyphs added while a stream is pending', async () => {
  for (const addDuringStream of [false, true]) {
    const fixture = provider('ttf');
    const original = fixture.font.createSubset.bind(fixture.font);
    let calls = 0;
    let release;
    let started;
    const firstStarted = new Promise(resolve => { started = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    fixture.font.createSubset = () => {
      const subset = original();
      const encode = subset.encodeStream.bind(subset);
      subset.encodeStream = () => {
        calls++;
        const source = encode();
        const wait = calls === 1;
        return Readable.from((async function* () {
          if (wait) { started(); await gate; }
          for await (const bytes of source) yield bytes;
        })());
      };
      return subset;
    };
    const document = await native.PDFDocument.create();
    document.registerFontkit(fixture.kit);
    const font = await document.embedFont(fixture.data, { subset: true });
    document.addPage().drawText('office', { font });
    const first = font.embed();
    const second = font.embed();
    await firstStarted;
    if (addDuringStream) document.getPage(0).drawText('office AVATAR', { font });
    release();
    await Promise.all([first, second]);
    assert.equal(calls, addDuringStream ? 2 : 1);
    const parsed = await upstream.PDFDocument.load(await document.save());
    const text = addDuringStream ? 'office AVATAR' : 'office';
    const key = [...new Set(fixture.record.shapes[text])].join(',');
    assert.deepEqual(details(parsed)[0].program, Buffer.from(fixture.record.programs[key], 'base64'));
  }
});

test('native font programs, Unicode maps and embedded page forms use Flate streams', async () => {
  const fixture = provider('ttf');
  const document = await native.PDFDocument.create();
  document.registerFontkit(fixture.kit);
  const font = await document.embedFont(fixture.data);
  document.addPage().drawText('office', { font });
  const form = await document.embedPage(document.getPage(0));
  document.addPage().drawPage(form);
  const parsed = await upstream.PDFDocument.load(await document.save());
  const top = customFonts(parsed)[0][1];
  const descendant = top.lookup(name('DescendantFonts'), upstream.PDFArray).lookup(0, upstream.PDFDict);
  const descriptor = descendant.lookup(name('FontDescriptor'), upstream.PDFDict);
  const program = descriptor.lookup(name('FontFile2'), upstream.PDFRawStream);
  const mapping = top.lookup(name('ToUnicode'), upstream.PDFRawStream);
  const embedded = parsed.context.enumerateIndirectObjects().find(([, value]) => value instanceof upstream.PDFRawStream && value.dict.get(name('Subtype'))?.toString() === '/Form')[1];
  for (const stream of [program, mapping, embedded]) assert.equal(stream.dict.get(name('Filter')).toString(), '/FlateDecode');
  assert.deepEqual(Buffer.from(upstream.decodePDFRawStream(program).decode()), Buffer.from(fixture.data));
  assert.ok(program.getContents().length < fixture.data.length);
});
