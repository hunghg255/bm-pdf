'use strict';

// Saves the native graph as it is, without first writing pending JS edits.
const rawSave = document => require('../lib/native/state').rawMethods.save.call(document._native);

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');

async function fixture(compressed) {
  const document = await upstream.PDFDocument.create({ updateMetadata: false });
  const page = document.addPage();
  const context = document.context;
  const root = context.nextRef();
  const number = context.register(upstream.PDFNumber.of(12));
  const dictionary = context.obj({
    Nested: [{ Values: [1, false, null, number], Empty: {} }, []],
    Literal: upstream.PDFString.of('line\\n\\050text\\051'),
    Hex: upstream.PDFHexString.of('aB C'), Self: root, Null: null,
  });
  dictionary.set(upstream.PDFName.of('A#2341'), upstream.PDFString.of('hash key'));
  context.assign(root, dictionary);
  const array = context.register(context.obj([root, { Child: 'name', Empty: [] }, number]));
  const removed = context.register(context.obj({ Remove: true }));
  page.node.set(upstream.PDFName.of('PrivateRoot'), root);
  page.node.set(upstream.PDFName.of('PrivateArray'), array);
  page.node.Resources().set(upstream.PDFName.of('Properties'), context.obj({ Private: root }));
  page.pushOperators(upstream.pushGraphicsState(), upstream.popGraphicsState());
  return { bytes: await document.save({ useObjectStreams: compressed }), root, array, number, removed };
}

function references(input, implementation) {
  return Object.fromEntries(['root', 'array', 'number', 'removed'].map(key => [key, implementation.PDFRef.of(input[key].objectNumber, input[key].generationNumber)]));
}

function report(object, implementation) {
  if (object === undefined) return null;
  if (object instanceof implementation.PDFDict) return ['dictionary', object.entries().map(([key, value]) => [key.toString(), report(value, implementation)])];
  if (object instanceof implementation.PDFArray) return ['array', object.asArray().map(value => report(value, implementation))];
  return [object.constructor.name, object.toString()];
}

test('loaded dictionaries and arrays preserve nested types, one-hop references and stable identity', async () => {
  for (const compressed of [false, true]) {
    const input = await fixture(compressed);
    const expected = await upstream.PDFDocument.load(input.bytes, { updateMetadata: false });
    const document = await native.PDFDocument.load(input.bytes, { updateMetadata: false });
    const refs = references(input, native);
    for (const name of ['root', 'array']) {
      const actual = document.context.lookup(refs[name]);
      assert.deepEqual(report(actual, native), report(expected.context.lookup(input[name]), upstream));
      assert.equal(actual.context, document.context);
      assert.equal(document.context.lookup(refs[name]), actual);
      assert.equal(document.context.getObjectRef(actual), refs[name]);
    }
    const root = document.context.lookup(refs.root, native.PDFDict);
    assert.equal(root.lookup(native.PDFName.of('Self'), native.PDFDict), root);
    assert.equal(root.get(native.PDFName.of('Null')), undefined);
    assert.equal(root.lookup(native.PDFName.of('Null'), native.PDFNull), native.PDFNull);
    const nested = root.lookup(native.PDFName.of('Nested'), native.PDFArray);
    const values = nested.lookup(0, native.PDFDict).lookup(native.PDFName.of('Values'), native.PDFArray);
    assert.equal(values.get(3), refs.number);
    assert.equal(values.lookup(3, native.PDFNumber).asNumber(), 12);
    document.setTitle('Unrelated graph edit');
    assert.equal(document.context.lookup(refs.root), root);
    assert.equal(root.lookup(native.PDFName.of('Nested')), nested);
    assert.throws(() => document.context.lookup(refs.root, native.PDFArray), native.UnexpectedObjectTypeError);
  }
});

test('nested loaded collection edits persist without another lookup and remain live across saves', async () => {
  mkdirSync('test-output', { recursive: true });
  for (const compressed of [false, true]) {
    const input = await fixture(compressed);
    const reports = [];
    for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
      const document = await implementation.PDFDocument.load(input.bytes, { updateMetadata: false });
      const refs = references(input, implementation);
      const context = document.context;
      const key = implementation.PDFName.of;
      const root = context.lookup(refs.root, implementation.PDFDict);
      const array = context.lookup(refs.array, implementation.PDFArray);
      const values = root.lookup(key('Nested'), implementation.PDFArray).lookup(0, implementation.PDFDict).lookup(key('Values'), implementation.PDFArray);
      values.push(implementation.PDFString.of('added'));
      root.delete(key('Hex'));
      root.dict.set(key('DirectMap'), implementation.PDFBool.True);
      array.array.push(implementation.PDFHexString.of('FE'));
      document.setTitle('Preserve unrelated native edit');
      const states = [];
      for (let round = 0; round < 2; round++) {
        const bytes = await document.save({ useObjectStreams: false });
        writeFileSync(`test-output/context-collections-${compressed}-${label}.pdf`, bytes);
        const parsed = await upstream.PDFDocument.load(bytes, { updateMetadata: false });
        states.push([report(parsed.context.lookup(input.root), upstream), report(parsed.context.lookup(input.array), upstream)]);
        assert.equal(parsed.getTitle(), 'Preserve unrelated native edit');
        if (round === 0) values.set(0, implementation.PDFNumber.of(99));
      }
      assert.equal(context.lookup(refs.root), root);
      assert.equal(context.lookup(refs.array), array);
      reports.push(states);
    }
    assert.deepEqual(reports[1], reports[0]);
    writeFileSync(`test-output/context-collections-${compressed}.json`, JSON.stringify(Object.fromEntries(['root', 'array', 'number', 'removed'].map(name => [name, [input[name].objectNumber, input[name].generationNumber]]))));
  }
});

test('existing collections can be replaced or deleted without reading and can be revived after save', async () => {
  const input = await fixture(true);
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(input.bytes, { updateMetadata: false });
    const refs = references(input, implementation);
    const replacement = document.context.obj([3, { Replaced: true }]);
    document.context.assign(refs.array, replacement);
    assert.equal(document.context.lookup(refs.array), replacement);
    assert.equal(document.context.delete(refs.removed), true);
    assert.equal(document.context.delete(refs.removed), false);
    await document.save({ useObjectStreams: false });
    assert.equal(document.context.delete(refs.array), true);
    const revived = document.context.obj({ Revived: 'yes' });
    document.context.assign(refs.removed, revived);
    const parsed = await upstream.PDFDocument.load(await document.save({ useObjectStreams: false }), { updateMetadata: false });
    reports.push([report(parsed.context.lookup(input.array), upstream), report(parsed.context.lookup(input.removed), upstream)]);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('borrowed nested parse failures leave the native graph unchanged and permit retry', async () => {
  const input = await fixture(false);
  const document = await native.PDFDocument.load(input.bytes, { updateMetadata: false });
  const root = document.context.lookup(references(input, native).root, native.PDFDict);
  const original = document._native.save();
  class Invalid extends native.PDFObject {
    sizeInBytes() { return 4; }
    copyBytesInto(buffer, offset) { buffer.set(Buffer.from('bad!'), offset); return 4; }
  }
  root.set(native.PDFName.of('Broken'), new Invalid());
  await assert.rejects(document.save());
  assert.deepEqual(rawSave(document), original);
  root.set(native.PDFName.of('Broken'), native.PDFString.of('fixed'));
  const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
  assert.equal(parsed.context.lookup(input.root).lookup(upstream.PDFName.of('Broken')).asString(), 'fixed');
});

test('unchanged borrowed collections refresh in place after native replacement without replaying stale bytes', async () => {
  const input = await fixture(false);
  const document = await native.PDFDocument.load(input.bytes, { updateMetadata: false });
  const reference = references(input, native).root;
  const before = document.context.lookup(reference);
  document._native.syncContextObjects([{ reference: { id: reference.objectNumber, generation: reference.generationNumber }, data: Buffer.from('<< /Changed 7 >>') }]);
  const changed = document.context.lookup(reference, native.PDFDict);
  assert.equal(changed, before);
  assert.equal(changed.lookup(native.PDFName.of('Changed')).asNumber(), 7);
  const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
  assert.equal(parsed.context.lookup(input.root).lookup(upstream.PDFName.of('Changed')).asNumber(), 7);
});

test('copying and embedding consume pending source collection edits without requiring source save', async () => {
  const input = await fixture(true);
  const reports = [];
  for (const implementation of [upstream, native]) {
    const source = await implementation.PDFDocument.load(input.bytes, { updateMetadata: false });
    const key = implementation.PDFName.of;
    const root = source.context.lookup(references(input, implementation).root, implementation.PDFDict);
    root.set(key('Copied'), implementation.PDFNumber.of(41));
    const destination = await implementation.PDFDocument.create({ updateMetadata: false });
    const [copied] = await destination.copyPages(source, [0]);
    destination.addPage(copied);
    root.set(key('Copied'), implementation.PDFNumber.of(42));
    const embedded = await destination.embedPage(source.getPage(0));
    destination.addPage().drawPage(embedded);
    const parsed = await upstream.PDFDocument.load(await destination.save({ useObjectStreams: false }), { updateMetadata: false });
    const first = parsed.getPage(0).node.lookup(upstream.PDFName.of('PrivateRoot'), upstream.PDFDict);
    const xobjects = parsed.getPage(1).node.Resources().lookup(upstream.PDFName.of('XObject'), upstream.PDFDict);
    const form = xobjects.lookup(xobjects.keys()[0], upstream.PDFRawStream);
    const resources = form.dict.lookup(upstream.PDFName.of('Resources'), upstream.PDFDict);
    const embeddedRoot = resources.lookup(upstream.PDFName.of('Properties'), upstream.PDFDict).lookup(upstream.PDFName.of('Private'), upstream.PDFDict);
    reports.push([first.lookup(upstream.PDFName.of('Copied')).asNumber(), embeddedRoot.lookup(upstream.PDFName.of('Copied')).asNumber()]);
  }
  assert.deepEqual(reports[0], [41, 42]);
  assert.deepEqual(reports[1], reports[0]);
});

test('managed structures read as pdf-lib typed dictionaries and accept whole-object edits', async () => {
  const input = await fixture(false);
  const source = await upstream.PDFDocument.load(input.bytes, { updateMetadata: false });
  const nested = source.context.register(source.context.obj({ Child: { Type: 'Page' } }));
  const document = await native.PDFDocument.load(await source.save({ useObjectStreams: false }), { updateMetadata: false });
  const page = source.getPage(0);
  const root = document.context.trailerInfo.Root;
  const tree = source.catalog.get(upstream.PDFName.of('Pages'));
  const treeRef = native.PDFRef.of(tree.objectNumber, tree.generationNumber);
  const pageRef = native.PDFRef.of(page.ref.objectNumber, page.ref.generationNumber);
  for (const selected of [root, treeRef, pageRef]) assert.ok(document.context.lookup(selected) instanceof native.PDFDict);
  assert.throws(() => document.context.assign(pageRef, native.PDFNull), /must be assigned dictionaries/);
  assert.throws(() => document.context.delete(root), /catalog cannot be deleted/);
  assert.throws(() => document.context.delete(treeRef), /page tree cannot be deleted/);
  const catalog = document.context.lookup(root, native.PDFDict).clone(document.context);
  catalog.set(native.PDFName.of('Lang'), native.PDFString.of('vi'));
  document.context.assign(root, catalog);
  const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
  assert.equal(parsed.catalog.lookup(upstream.PDFName.of('Lang')).decodeText(), 'vi');
  assert.equal(parsed.getPageCount(), source.getPageCount());
  assert.ok(document.context.lookup(native.PDFRef.of(nested.objectNumber, nested.generationNumber)).lookup(native.PDFName.of('Child')) instanceof native.PDFPageLeaf);
});
