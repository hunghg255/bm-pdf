'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');
const name = value => upstream.PDFName.of(value);

function report(document) {
  const names = document.catalog.lookupMaybe(name('Names'), upstream.PDFDict);
  const files = names?.lookupMaybe(name('EmbeddedFiles'), upstream.PDFDict)?.lookupMaybe(name('Names'), upstream.PDFArray);
  const scripts = names?.lookupMaybe(name('JavaScript'), upstream.PDFDict)?.lookupMaybe(name('Names'), upstream.PDFArray);
  const associated = document.catalog.lookupMaybe(name('AF'), upstream.PDFArray);
  const result = { files: [], scripts: [], associated: associated?.size() ?? 0 };
  for (let index = 0; index < (files?.size() ?? 0); index += 2) {
    const ref = files.get(index + 1);
    const spec = files.lookup(index + 1);
    const stream = spec.lookup(name('EF')).lookup(name('F'));
    const params = stream.dict.lookup(name('Params'));
    assert.ok(associated.asArray().some(value => value.toString() === ref.toString()));
    result.files.push({
      name: files.lookup(index).decodeText(), type: spec.lookup(name('Type')).toString(),
      legacy: Buffer.from(spec.lookup(name('F')).asBytes()), unicode: spec.lookup(name('UF')).decodeText(),
      description: spec.lookup(name('Desc'))?.decodeText(), relationship: spec.lookup(name('AFRelationship'))?.toString(),
      subtype: stream.dict.lookup(name('Subtype'))?.toString(), size: params.lookup(name('Size')).asNumber(),
      creation: params.lookup(name('CreationDate'))?.decodeText(), modification: params.lookup(name('ModDate'))?.decodeText(),
      data: Buffer.from(upstream.decodePDFRawStream(stream).decode()),
    });
  }
  for (let index = 0; index < (scripts?.size() ?? 0); index += 2) {
    const action = scripts.lookup(index + 1);
    result.scripts.push([scripts.lookup(index).decodeText(), action.lookup(name('Type')).toString(), action.lookup(name('S')).toString(), action.lookup(name('JS')).decodeText()]);
  }
  return result;
}

test('attachments and document JavaScript match names, Unicode, file options and AF relationships upstream', async () => {
  mkdirSync('test-output', { recursive: true });
  assert.deepEqual(native.AFRelationship, upstream.AFRelationship);
  const reports = [];
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    document.addPage([300, 200]);
    document.addJavaScript('start \u03a9', 'console.println("Hello \u{1f4c4}");');
    for (const [index, relationship] of Object.values(implementation.AFRelationship).entries()) {
      await document.attach(Uint8Array.from([0, index, 255]), index < 2 ? 'duplicate.bin' : `file-${index}-\u03a9\u{1f4c4}.bin`, {
        mimeType: 'application/octet-stream', description: `Description ${index} \u03a9`,
        creationDate: new Date('2001-02-03T04:05:06Z'), modificationDate: new Date('2024-02-29T10:20:30Z'), afRelationship: relationship,
      });
    }
    await document.attach(new Uint8Array(), '', { description: '', mimeType: '' });
    await document.attach(Uint8Array.from([8, 9]), 'escaped(1).txt', { mimeType: 'text/#41 \u00e9' });
    await document.attach('AAEC/w==', 'base64.bin');
    await document.attach(' data:application/octet-stream;base64,AwQF ', 'uri.bin');
    await document.attach(Uint8Array.from([6, 7]).buffer, 'buffer.bin');
    document.addJavaScript('start \u03a9', 'console.println("Second");');
    document.addJavaScript('', '');
    const bytes = await document.save();
    writeFileSync(`test-output/document-assets-${label}.pdf`, bytes);
    reports.push(report(await upstream.PDFDocument.load(bytes, { updateMetadata: false })));
    if (label === 'native') assert.deepEqual(await document.save(), bytes);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('pending attachments observe view/options/date edits until flush and remain frozen afterwards', async () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    document.addPage();
    const backing = Uint8Array.from([77, 1, 2, 3, 88]);
    const view = backing.subarray(1, 4);
    const date = new Date('2001-01-01T00:00:00Z');
    const options = { description: 'Before', creationDate: date };
    await document.attach(view, 'view.bin', options);
    view[1] = 9;
    options.description = 'At flush';
    date.setUTCFullYear(2002);
    await document.flush();
    view.fill(0);
    options.description = 'After';
    date.setUTCFullYear(2030);
    document.addJavaScript('late', 'console.println("Late");');
    const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
    reports.push(report(parsed));
    assert.deepEqual(reports.at(-1).files[0].data, Buffer.from([1, 9, 3]));
    assert.equal(reports.at(-1).files[0].description, 'At flush');
    assert.equal(reports.at(-1).files[0].creation, 'D:20020101000000Z');
    await document.flush();
    assert.deepEqual(report(await upstream.PDFDocument.load(await document.save(), { updateMetadata: false })), reports.at(-1));
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('loaded indirect name trees and AF arrays retain aliases, old entries and private categories', async () => {
  const source = await upstream.PDFDocument.create({ updateMetadata: false });
  source.addPage();
  await source.attach(Uint8Array.from([1, 2, 3]), 'old.bin');
  source.addJavaScript('old', 'console.println("Old");');
  await source.flush();
  const names = source.catalog.lookup(name('Names'));
  const fileTree = names.lookup(name('EmbeddedFiles'));
  const scripts = names.lookup(name('JavaScript'));
  const oldSpec = fileTree.lookup(name('Names')).lookup(1);
  const privateSpec = source.context.register(source.context.obj({ Type: 'Filespec', F: upstream.PDFString.of('private.bin'), UF: upstream.PDFHexString.fromText('private.bin'), EF: oldSpec.lookup(name('EF')) }));
  source.catalog.lookup(name('AF')).push(privateSpec);
  const fileArray = source.context.register(fileTree.lookup(name('Names')));
  const scriptArray = source.context.register(scripts.lookup(name('Names')));
  fileTree.set(name('Names'), fileArray);
  scripts.set(name('Names'), scriptArray);
  fileTree.set(name('Private'), upstream.PDFNumber.of(42));
  names.set(name('EmbeddedFiles'), source.context.register(fileTree));
  names.set(name('JavaScript'), source.context.register(scripts));
  names.set(name('PrivateCategory'), source.context.obj({ Keep: 7 }));
  const namesRef = source.context.register(names);
  const afRef = source.context.register(source.catalog.lookup(name('AF')));
  source.catalog.set(name('Names'), namesRef);
  source.catalog.set(name('AF'), afRef);
  source.catalog.set(name('AliasNames'), namesRef);
  source.catalog.set(name('AliasFiles'), fileArray);
  source.catalog.set(name('AliasScripts'), scriptArray);
  source.catalog.set(name('AliasAF'), afRef);
  const input = await source.save();
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(input, { updateMetadata: false });
    await document.attach(Uint8Array.from([4, 5]), 'new.bin', { afRelationship: implementation.AFRelationship.Data });
    document.addJavaScript('new', 'console.println("New");');
    const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
    reports.push(report(parsed));
    assert.equal(parsed.catalog.get(name('Names')).toString(), namesRef.toString());
    assert.equal(parsed.catalog.get(name('AF')).toString(), afRef.toString());
    assert.equal(parsed.catalog.lookup(name('AliasFiles')).size(), 4);
    assert.equal(parsed.catalog.lookup(name('AliasScripts')).size(), 4);
    assert.equal(parsed.catalog.lookup(name('AliasAF')).size(), 3);
    assert.equal(parsed.catalog.lookup(name('AliasAF')).lookup(1).lookup(name('UF')).decodeText(), 'private.bin');
    assert.equal(parsed.catalog.lookup(name('AliasNames')).lookup(name('PrivateCategory')).lookup(name('Keep')).asNumber(), 7);
    assert.equal(parsed.catalog.lookup(name('Names')).lookup(name('EmbeddedFiles')).lookup(name('Private')).asNumber(), 42);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('invalid attachment/script arguments do not enqueue assets', async () => {
  const document = await native.PDFDocument.create({ updateMetadata: false });
  document.addPage();
  const before = await document.save();
  for (const invalid of [() => document.attach({}, 'file'), () => document.attach(new Uint8Array(), null), () => document.attach(new Uint8Array(), 'file', { mimeType: 1 }), () => document.attach(new Uint8Array(), 'file', { description: null }), () => document.attach(new Uint8Array(), 'file', { creationDate: 'today' }), () => document.attach(new Uint8Array(), 'file', { afRelationship: 'FormData' })]) {
    await assert.rejects(invalid());
    assert.deepEqual(await document.save(), before);
  }
  assert.throws(() => document.addJavaScript(null, 'script'));
  assert.throws(() => document.addJavaScript('name', 42));
  assert.deepEqual(await document.save(), before);
});

test('failed pending options can be corrected and retried without duplicate names', async () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    document.addPage();
    const options = {};
    await document.attach(Uint8Array.from([9]), 'retry.bin', options);
    Object.defineProperty(options, 'description', { configurable: true, get() { throw new Error('Pending option failure'); } });
    await assert.rejects(document.flush(), /Pending option failure/);
    Object.defineProperty(options, 'description', { configurable: true, value: 'Recovered' });
    await document.flush();
    await document.flush();
    reports.push(report(await upstream.PDFDocument.load(await document.save(), { updateMetadata: false })));
  }
  assert.deepEqual(reports[1], reports[0]);
  assert.equal(reports[1].files.length, 1);
});

test('malformed loaded name-tree edits fail transactionally in the native graph', async () => {
  const source = await upstream.PDFDocument.create({ updateMetadata: false });
  source.addPage();
  source.catalog.set(name('Names'), source.context.obj({ EmbeddedFiles: { Names: 42 }, JavaScript: { Names: 42 } }));
  const input = await source.save();
  const document = await native.PDFDocument.load(input, { updateMetadata: false });
  const before = document._native.save();
  await document.attach(Uint8Array.from([1]), 'bad.bin');
  await assert.rejects(document.flush(), /InvalidDocumentNameTree/);
  assert.deepEqual(document._native.save(), before);
  const scripts = await native.PDFDocument.load(input, { updateMetadata: false });
  const scriptBefore = scripts._native.save();
  scripts.addJavaScript('bad', 'console.println("Never embedded");');
  await assert.rejects(scripts.flush(), /InvalidDocumentNameTree/);
  assert.deepEqual(scripts._native.save(), scriptBefore);
});

test('copyPages flushes pending source assets but does not copy catalog assets to the destination', async () => {
  for (const implementation of [upstream, native]) {
    const source = await implementation.PDFDocument.create({ updateMetadata: false });
    source.addPage();
    const input = Uint8Array.from([5]);
    await source.attach(input, 'source.bin');
    source.addJavaScript('source', 'console.println("Source");');
    const destination = await implementation.PDFDocument.create({ updateMetadata: false });
    destination.addPage((await destination.copyPages(source, [0]))[0]);
    input[0] = 90;
    const original = report(await upstream.PDFDocument.load(await source.save(), { updateMetadata: false }));
    assert.deepEqual(original.files[0].data, Buffer.from([5]));
    assert.equal(original.scripts.length, 1);
    assert.deepEqual(report(await upstream.PDFDocument.load(await destination.save(), { updateMetadata: false })), { files: [], scripts: [], associated: 0 });
  }
});

test('overlapping native flush/save calls embed each queued file and script once', async () => {
  const document = await native.PDFDocument.create({ updateMetadata: false });
  document.addPage();
  for (let index = 0; index < 6; index++) {
    await document.attach(Uint8Array.from([index]), `file${index}`);
    document.addJavaScript(`script${index}`, `console.println(${index});`);
  }
  await Promise.all(Array.from({ length: 12 }, (_, index) => index % 2 ? document.flush() : document.save()));
  const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
  const values = report(parsed);
  assert.equal(values.files.length, 6);
  assert.equal(values.scripts.length, 6);
  assert.equal(values.associated, 6);
  assert.equal(parsed.context.enumerateIndirectObjects().filter(([, value]) => value instanceof upstream.PDFRawStream && value.dict.get(name('Type'))?.toString() === '/EmbeddedFile').length, 6);
});
