'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const upstream = require('pdf-lib');
const native = require('..');
const name = upstream.PDFName.of;
const toRef = (implementation, reference) => implementation.PDFRef.of(reference.objectNumber, reference.generationNumber);

async function fixture() {
  const document = await upstream.PDFDocument.create({ updateMetadata: false });
  const pages = [document.addPage(), document.addPage(), document.addPage()];
  const reference = upstream.PDFRef.of(400, 7);
  const zero = upstream.PDFRef.of(0);
  const dangling = upstream.PDFRef.of(90000, 3);
  document.context.assign(reference, document.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [0, 0, 10, 10], P: pages[2].ref }));
  const direct = document.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [0, 0, 10, 10] });
  pages[0].node.set(name('Annots'), document.context.obj([reference, direct, null]));
  pages[1].node.set(name('Annots'), document.context.register(document.context.obj([reference, zero, dangling])));
  return { bytes: await document.save({ useObjectStreams: false }), reference, zero, dangling };
}

test('annotation search uses membership/generation, with the upstream stale-page-cache difference recorded', async () => {
  const { bytes, reference, zero, dangling } = await fixture();
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(bytes, { updateMetadata: false });
    const [first, second] = document.getPages();
    const selected = toRef(implementation, reference);
    assert.equal(document.findPageForAnnotationRef(selected), first);
    assert.equal(document.findPageForAnnotationRef(toRef(implementation, zero)), second);
    assert.equal(document.findPageForAnnotationRef(toRef(implementation, dangling)), second);
    assert.equal(document.findPageForAnnotationRef(implementation.PDFRef.of(400, 0)), undefined);
    assert.equal(document.findPageForAnnotationRef(implementation.PDFRef.of(300)), undefined);
    for (const values of [[-1], [1.5], [2 ** 40], [1, 65536], [Infinity], [NaN]]) {
      assert.equal(document.findPageForAnnotationRef(implementation.PDFRef.of(...values)), undefined);
    }
    assert.equal(document.findPageForAnnotationRef(undefined), undefined);
    document.removePage(0);
    assert.ok(document.findPageForAnnotationRef(selected) === (implementation === upstream ? first : second), 'Upstream retains its cached removed page until cache invalidation; native scans active pages');
    document.insertPage(1, first);
    assert.equal(document.findPageForAnnotationRef(selected), second);
    document.removePage(0);
    assert.ok(document.findPageForAnnotationRef(selected) === (implementation === upstream ? second : first), 'Record the upstream page-cache discrepancy rather than treating it as parity');
    const reopened = await implementation.PDFDocument.load(await document.save(), { updateMetadata: false });
    assert.equal(reopened.findPageForAnnotationRef(selected), reopened.getPage(0));
  }
});

test('annotation search skips null and dangling annotation arrays and rejects wrong types without writes', async () => {
  for (const value of [upstream.PDFNull, upstream.PDFRef.of(90000), upstream.PDFNumber.of(42)]) {
    const source = await upstream.PDFDocument.create({ updateMetadata: false });
    source.addPage().node.set(name('Annots'), value);
    const bytes = await source.save();
    for (const implementation of [upstream, native]) {
      const document = await implementation.PDFDocument.load(bytes, { updateMetadata: false });
      const before = implementation === native ? document._native.save() : undefined;
      for (const reference of [implementation.PDFRef.of(99), undefined]) {
        if (value instanceof upstream.PDFNumber) assert.throws(() => document.findPageForAnnotationRef(reference));
        else assert.equal(document.findPageForAnnotationRef(reference), undefined);
      }
      if (implementation === native) assert.deepEqual(document._native.save(), before);
    }
  }
});

test('annotation search resolves widget refs on created and copied pages', async () => {
  for (const implementation of [upstream, native]) {
    const source = await implementation.PDFDocument.create({ updateMetadata: false });
    const page = source.addPage();
    const box = source.getForm().createCheckBox('box');
    box.addToPage(page);
    const parsed = await upstream.PDFDocument.load(await source.save(), { updateMetadata: false });
    const reference = parsed.getPage(0).node.Annots().get(0);
    assert.equal(source.findPageForAnnotationRef(toRef(implementation, reference)), page);
    const target = await implementation.PDFDocument.create({ updateMetadata: false });
    const [copied] = await target.copyPages(source, [0]);
    target.addPage(copied);
    const parsedCopy = await upstream.PDFDocument.load(await target.save(), { updateMetadata: false });
    const copiedRef = parsedCopy.getPage(0).node.Annots().get(0);
    assert.equal(target.findPageForAnnotationRef(toRef(implementation, copiedRef)), copied);
  }
});

test('native annotation search sees unsaved field removal and flatten overrides', async () => {
  const source = await upstream.PDFDocument.create({ updateMetadata: false });
  const page = source.addPage();
  source.getForm().createCheckBox('box').addToPage(page);
  const bytes = await source.save();
  const reference = page.node.Annots().get(0);
  for (const action of ['remove', 'flatten']) {
    const document = await native.PDFDocument.load(bytes, { updateMetadata: false });
    const selected = toRef(native, reference);
    assert.equal(document.findPageForAnnotationRef(selected), document.getPage(0));
    const form = document.getForm();
    if (action === 'remove') form.removeField(form.getCheckBox('box'));
    else form.flatten();
    assert.equal(document.findPageForAnnotationRef(selected), undefined);
    const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
    assert.equal(parsed.findPageForAnnotationRef(reference), undefined);
  }
});
