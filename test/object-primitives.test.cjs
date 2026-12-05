'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const upstream = require('pdf-lib');
const native = require('..');

function compareBytes(actual, expected) {
  assert.equal(actual.sizeInBytes(), expected.sizeInBytes());
  assert.equal(actual.toString(), expected.toString());
  for (const offset of [0, 3, -1]) {
    for (const length of [0, 2, actual.sizeInBytes() + 7]) {
      const actualBuffer = new Uint8Array(length).fill(0xcc);
      const expectedBuffer = new Uint8Array(length).fill(0xcc);
      assert.equal(actual.copyBytesInto(actualBuffer, offset), expected.copyBytesInto(expectedBuffer, offset));
      assert.deepEqual(actualBuffer, expectedBuffer);
    }
  }
}

test('PDF booleans and null retain source singleton and byte-copy semantics', () => {
  for (const value of ['True', 'False']) {
    const actual = native.PDFBool[value];
    const expected = upstream.PDFBool[value];
    assert.ok(actual instanceof native.PDFBool);
    assert.ok(actual instanceof native.PDFObject);
    assert.equal(actual.asBoolean(), expected.asBoolean());
    assert.equal(actual.clone(), actual);
    compareBytes(actual, expected);
  }
  assert.equal(native.PDFNull.asNull(), null);
  assert.equal(native.PDFNull.clone(), native.PDFNull);
  assert.ok(native.PDFNull instanceof native.PDFObject);
  assert.equal(typeof native.PDFNull, typeof upstream.PDFNull);
  compareBytes(native.PDFNull, upstream.PDFNull);
  assert.throws(() => new native.PDFBool({}, true), native.PrivateConstructorError);
  assert.equal(new native.PrivateConstructorError('PDFBool').message, new upstream.PrivateConstructorError('PDFBool').message);
});

test('PDFRef interns object/generation pairs with source tags and serialization', () => {
  for (const values of [[0], [0, 21], [94, 0], [4678, 9120], [4294967295, 65535], [Number.MAX_SAFE_INTEGER, 123], [-1, -3], [1.5, 2.25], [1e21, 0]]) {
    const actual = native.PDFRef.of(...values);
    const expected = upstream.PDFRef.of(...values);
    assert.ok(actual instanceof native.PDFObject);
    assert.equal(native.PDFRef.of(...values), actual);
    assert.equal(actual.clone(), actual);
    assert.equal(actual.objectNumber, expected.objectNumber);
    assert.equal(actual.generationNumber, expected.generationNumber);
    assert.equal(actual.tag, expected.tag);
    compareBytes(actual, expected);
  }
  assert.notEqual(native.PDFRef.of(4, 0), native.PDFRef.of(4, 1));
  assert.equal(native.PDFRef.of(4), native.PDFRef.of(4, 0));
  assert.throws(() => new native.PDFRef({}, 1, 0), native.PrivateConstructorError);
});

test('PDFInvalidObject preserves raw bytes, views and clone ownership like upstream', () => {
  for (const input of [new Uint8Array(), Uint8Array.from([0, 12, 255, 39, 92, 128, 10]), Uint8Array.from([9, 0, 255, 8]).subarray(1, 3)]) {
    const actual = native.PDFInvalidObject.of(input);
    const expected = upstream.PDFInvalidObject.of(input);
    compareBytes(actual, expected);
    assert.ok(actual instanceof native.PDFObject);
    const actualClone = actual.clone();
    const expectedClone = expected.clone();
    assert.notEqual(actualClone, actual);
    input.fill(7);
    compareBytes(actual, expected);
    compareBytes(actualClone, expectedClone);
    if (input.length) assert.notDeepEqual(actualClone.data, actual.data);
  }
});

test('form refs are interned native object identities and dirty methods drive appearances', async () => {
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    const page = document.addPage();
    const form = document.getForm();
    const field = form.createTextField('text');
    field.setText('Existing text');
    field.addToPage(page);
    form.updateFieldAppearances();
    assert.ok(field.ref instanceof implementation.PDFRef);
    assert.equal(field.ref, implementation.PDFRef.of(field.ref.objectNumber, field.ref.generationNumber));
    assert.equal(field.ref, form.getTextField('text').ref);
    assert.equal(form.fieldIsDirty(field.ref), false);
    form.markFieldAsDirty(field.ref);
    assert.equal(field.needsAppearancesUpdate(), true);
    assert.equal(field.isDirty(), true);
    form.markFieldAsClean(field.ref);
    assert.equal(field.isDirty(), false);
    field.markAsDirty();
    assert.equal(form.fieldIsDirty(field.ref), true);
    field.markAsClean();
    assert.equal(form.fieldIsDirty(field.ref), false);
    field.markAsDirty();
    await document.save();
    assert.equal(form.fieldIsDirty(field.ref), false);
    const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
    assert.equal(parsed.getForm().getTextField('text').ref.toString(), field.ref.toString());
    form.markFieldAsDirty(undefined);
    assert.equal(form.fieldIsDirty(undefined), true);
    form.markFieldAsClean(undefined);
    assert.equal(form.fieldIsDirty(undefined), false);
    for (const method of ['markFieldAsDirty', 'markFieldAsClean', 'fieldIsDirty']) {
      for (const invalid of [null, 1, '1 0 R', { objectNumber: 1, generationNumber: 0 }]) assert.throws(() => form[method](invalid), TypeError);
    }
    const absent = implementation.PDFRef.of(90000, 7);
    form.markFieldAsDirty(absent);
    assert.equal(form.fieldIsDirty(absent), true);
    form.markFieldAsClean(absent);
  }
});

test('loaded fields expose actual nonzero-generation references without renumbering', async () => {
  const source = await upstream.PDFDocument.create({ updateMetadata: false });
  source.addPage();
  const form = source.getForm();
  const field = form.createTextField('generation');
  const reference = upstream.PDFRef.of(300, 7);
  source.context.assign(reference, field.acroField.dict);
  source.context.delete(field.ref);
  form.acroForm.dict.set(upstream.PDFName.of('Fields'), source.context.obj([reference]));
  const bytes = await source.save({ useObjectStreams: false });
  const document = await native.PDFDocument.load(bytes, { updateMetadata: false });
  const actual = document.getForm().getTextField('generation');
  assert.equal(actual.ref, native.PDFRef.of(300, 7));
  actual.setText('Native edit');
  assert.equal(document.getForm().fieldIsDirty(actual.ref), true);
  const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
  assert.equal(parsed.getForm().getTextField('generation').ref.toString(), '300 7 R');
  assert.equal(parsed.getForm().getTextField('generation').getText(), 'Native edit');
});

test('operator byte serialization uses raw object bytes rather than debug strings', async () => {
  const streams = [];
  for (const implementation of [upstream, native]) {
    const bytes = Uint8Array.from(Buffer.from('% opaque\x00\xff\n', 'latin1'));
    const opaque = implementation.PDFInvalidObject.of(bytes);
    const operator = implementation.PDFOperator.of('q', [opaque]);
    const other = implementation === upstream ? native : upstream;
    compareBytes(operator, other.PDFOperator.of('q', [other.PDFInvalidObject.of(bytes)]));
    const cloned = operator.clone();
    bytes.fill(32);
    const clonedBytes = new Uint8Array(cloned.sizeInBytes());
    cloned.copyBytesInto(clonedBytes, 0);
    assert.match(Buffer.from(clonedBytes).toString('latin1'), /opaque\x00\xff/);
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    document.addPage().pushOperators(cloned, implementation.popGraphicsState());
    const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
    const content = parsed.getPage(0).node.Contents().asArray().map(reference => Buffer.from(upstream.decodePDFRawStream(parsed.context.lookup(reference)).decode()));
    const stream = Buffer.concat(content);
    assert.equal(stream.includes(Buffer.from('PDFInvalidObject')), false);
    assert.equal(stream.includes(Buffer.from('% opaque\x00\xff\n q\nQ\n', 'latin1')), true);
    streams.push(stream);
  }
  assert.deepEqual(streams[1], streams[0]);
});

test('native load/save preserves zero and maximum references in private catalog entries', async () => {
  const source = await upstream.PDFDocument.create({ updateMetadata: false });
  source.addPage();
  source.catalog.set(upstream.PDFName.of('PrivateZero'), upstream.PDFRef.of(0));
  source.catalog.set(upstream.PDFName.of('PrivateMax'), upstream.PDFRef.of(4294967295, 65535));
  const document = await native.PDFDocument.load(await source.save(), { updateMetadata: false });
  const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
  assert.equal(parsed.catalog.get(upstream.PDFName.of('PrivateZero')), upstream.PDFRef.of(0));
  assert.equal(parsed.catalog.get(upstream.PDFName.of('PrivateMax')), upstream.PDFRef.of(4294967295, 65535));
});
