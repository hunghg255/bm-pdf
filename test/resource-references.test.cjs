'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');
const { makePng } = require('./image-fixtures.cjs');
const { provider } = require('./custom-font-provider.cjs');
const name = upstream.PDFName.of;
const oracleRef = reference => upstream.PDFRef.of(reference.objectNumber, reference.generationNumber);
const lookup = (document, reference) => document.context.lookup(oracleRef(reference));
const references = dictionary => dictionary.entries().map(([, value]) => value.toString());

test('page refs remain real, stable identities across saves, edits, remove/reinsert and copy', async () => {
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    const first = document.addPage([200, 100]);
    const second = document.addPage([300, 150]);
    const original = first.ref;
    assert.ok(original instanceof implementation.PDFRef);
    assert.equal(document.getPage(0).ref, original);
    assert.notEqual(first.ref, second.ref);
    for (let iteration = 0; iteration < 3; iteration++) {
      first.drawText(`Edit ${iteration}`);
      const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
      assert.equal(parsed.getPage(0).ref, oracleRef(first.ref));
      assert.equal(parsed.getPage(1).ref, oracleRef(second.ref));
      assert.equal(first.ref, original);
    }
    document.removePage(0);
    document.insertPage(1, first);
    const reordered = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
    assert.equal(reordered.getPage(0).ref, oracleRef(second.ref));
    assert.equal(reordered.getPage(1).ref, oracleRef(original));
    const destination = await implementation.PDFDocument.create({ updateMetadata: false });
    const copied = await destination.copyPages(document, [1, 1, 0]);
    for (const page of copied) destination.addPage(page);
    assert.notEqual(copied[0].ref, copied[1].ref);
    const parsedCopy = await upstream.PDFDocument.load(await destination.save(), { updateMetadata: false });
    copied.forEach((page, index) => assert.equal(parsedCopy.getPage(index).ref, oracleRef(page.ref)));
  }
});

test('each standard font embedding has its own native ref including aliases and unused fonts', async () => {
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    const fonts = Object.values(implementation.StandardFonts).map(font => document.embedStandardFont(font));
    fonts.push(document.embedStandardFont('Helvetica'), document.embedStandardFont('Helvetica', 'Alias'));
    assert.equal(new Set(fonts.map(font => font.ref)).size, fonts.length);
    const page = document.addPage();
    page.drawText('Hello', { font: fonts.at(-2) });
    const field = document.getForm().createTextField('shared');
    field.setText('Shared font');
    field.addToPage(page, { font: fonts.at(-2) });
    field.updateAppearances(fonts.at(-2));
    const savedRefs = fonts.map(font => font.ref);
    for (let iteration = 0; iteration < 2; iteration++) {
      const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
      for (const [index, font] of fonts.entries()) {
        assert.equal(font.ref, savedRefs[index]);
        assert.ok(font.ref instanceof implementation.PDFRef);
        const dictionary = lookup(parsed, font.ref);
        assert.equal(dictionary.lookup(name('Type')).toString(), '/Font');
        assert.equal(dictionary.lookup(name('Subtype')).toString(), '/Type1');
        assert.equal(dictionary.lookup(name('BaseFont')).decodeText(), index === fonts.length - 1 ? 'Alias' : font.name);
      }
      const pageFonts = parsed.getPage(0).node.Resources().lookup(name('Font'), upstream.PDFDict);
      assert.ok(references(pageFonts).includes(fonts.at(-2).ref.toString()));
      const appearance = parsed.getForm().getTextField('shared').acroField.getWidgets()[0].getNormalAppearance();
      const appearanceFonts = parsed.context.lookup(appearance).dict.lookup(name('Resources')).lookup(name('Font'));
      assert.ok(references(appearanceFonts).includes(fonts.at(-2).ref.toString()));
    }
  }
});

test('image refs identify actual PNG and JPEG streams and shared field appearances', async () => {
  mkdirSync('test-output', { recursive: true });
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    const png = await document.embedPng(makePng({ width: 2, height: 2, pixel: () => [200, 100, 50, 128] }));
    const jpeg = await document.embedJpg(Uint8Array.from(Buffer.from(readFileSync('test/fixtures/rgb.jpg.b64', 'utf8'), 'base64')));
    const page = document.addPage();
    page.drawImage(png);
    page.drawImage(jpeg);
    const button = document.getForm().createButton('image');
    button.addToPage('Image', page);
    button.setImage(png);
    const originalRefs = [page.ref, png.ref, jpeg.ref];
    assert.equal(new Set(originalRefs).size, 3);
    for (let iteration = 0; iteration < 2; iteration++) {
      const bytes = await document.save();
      writeFileSync(`test-output/resource-refs-${label}.pdf`, bytes);
      writeFileSync(`test-output/resource-refs-${label}.json`, JSON.stringify(originalRefs.map(reference => [reference.objectNumber, reference.generationNumber])));
      const parsed = await upstream.PDFDocument.load(bytes, { updateMetadata: false });
      for (const image of [png, jpeg]) {
        assert.ok(image.ref instanceof implementation.PDFRef);
        const stream = lookup(parsed, image.ref);
        assert.equal(stream.dict.lookup(name('Subtype')).toString(), '/Image');
      }
      assert.equal(lookup(parsed, png.ref).dict.lookup(name('SMask')).dict.lookup(name('Subtype')).toString(), '/Image');
      const xobjects = parsed.getPage(0).node.Resources().lookup(name('XObject'));
      assert.ok(references(xobjects).includes(png.ref.toString()));
      assert.ok(references(xobjects).includes(jpeg.ref.toString()));
      const widget = parsed.getForm().getButton('image').acroField.getWidgets()[0];
      const appearance = parsed.context.lookup(widget.getNormalAppearance());
      assert.ok(references(appearance.dict.lookup(name('Resources')).lookup(name('XObject'))).includes(png.ref.toString()));
      assert.deepEqual([page.ref, png.ref, jpeg.ref], originalRefs);
    }
  }
});

test('embedded page refs address stable Form XObjects after explicit embed and later resources', async () => {
  for (const implementation of [upstream, native]) {
    const source = await implementation.PDFDocument.create({ updateMetadata: false });
    source.addPage([200, 100]).drawText('Source');
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    const embedded = await document.embedPage(source.getPage(0));
    const original = embedded.ref;
    assert.ok(original instanceof implementation.PDFRef);
    await embedded.embed();
    const page = document.addPage();
    page.drawPage(embedded);
    for (let iteration = 0; iteration < 2; iteration++) {
      const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
      const form = lookup(parsed, original);
      assert.equal(form.dict.lookup(name('Subtype')).toString(), '/Form');
      assert.ok(references(parsed.getPage(0).node.Resources().lookup(name('XObject'))).includes(original.toString()));
      assert.equal(embedded.ref, original);
      await document.embedPng(makePng());
    }
  }
});

test('TTF and CFF subset updates keep the public Type0 root ref unchanged', async () => {
  for (const kind of ['ttf', 'cff']) for (const implementation of [upstream, native]) {
    const { kit, data } = provider(kind);
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    document.registerFontkit(kit);
    const font = await document.embedFont(data, { subset: true });
    const original = font.ref;
    const page = document.addPage();
    for (const text of ['office', 'office AVATAR']) {
      page.drawText(text, { font });
      await document.flush();
      const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
      assert.equal(font.ref, original);
      assert.equal(lookup(parsed, font.ref).lookup(name('Subtype')).toString(), '/Type0');
      assert.ok(references(parsed.getPage(0).node.Resources().lookup(name('Font'))).includes(original.toString()));
    }
  }
});

test('loaded pages retain original nonzero generation through native edits', async () => {
  const source = await upstream.PDFDocument.create({ updateMetadata: false });
  const page = source.addPage([300, 200]);
  const reference = upstream.PDFRef.of(300, 7);
  source.context.assign(reference, page.node);
  source.context.delete(page.ref);
  source.catalog.Pages().Kids().set(0, reference);
  const bytes = await source.save({ useObjectStreams: false });
  const document = await native.PDFDocument.load(bytes, { updateMetadata: false });
  const loaded = document.getPage(0);
  assert.equal(loaded.ref, native.PDFRef.of(300, 7));
  loaded.drawText('Edited');
  const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
  assert.equal(parsed.getPage(0).ref, reference);
});
