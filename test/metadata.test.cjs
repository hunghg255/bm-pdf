'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');
const name = value => upstream.PDFName.of(value);
const fields = ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModificationDate'];
const report = document => Object.fromEntries(fields.map(field => {
  const value = document[`get${field}`]();
  return [field, value instanceof Date ? value.getTime() : value];
}));

async function withClock(action) {
  const OriginalDate = Date;
  const now = OriginalDate.parse('2026-12-06T01:02:03.456Z');
  global.Date = class extends OriginalDate {
    constructor(...values) { super(...(values.length ? values : [now])); }
    static now() { return now; }
  };
  try { return await action(now); } finally { global.Date = OriginalDate; }
}

test('all document metadata fields, UTC dates, language and title-bar preference round-trip', async () => {
  mkdirSync('test-output', { recursive: true });
  const reports = [];
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    document.addPage([300, 200]);
    document.setTitle('Ti\u1ebfng Vi\u1ec7t \u{1f4c4}', { showInWindowTitleBar: true });
    document.setAuthor('Author \u03a9');
    document.setSubject('Subject');
    document.setKeywords(['one', 'two']);
    document.setCreator('Creator');
    document.setProducer('Producer');
    document.setCreationDate(new Date('2001-02-03T04:05:06.789Z'));
    document.setModificationDate(new Date('2024-02-29T10:20:30.999Z'));
    document.setLanguage('vi-VN');
    const bytes = await document.save();
    writeFileSync(`test-output/metadata-${label}.pdf`, bytes);
    const parsed = await upstream.PDFDocument.load(bytes, { updateMetadata: false });
    const reopened = await implementation.PDFDocument.load(bytes, { updateMetadata: false });
    reports.push([report(document), report(parsed), report(reopened)]);
    assert.equal(parsed.catalog.lookup(name('Lang')).decodeText(), 'vi-VN');
    assert.equal(parsed.catalog.getViewerPreferences().getDisplayDocTitle(), true);
    assert.equal(parsed.context.lookup(parsed.context.trailerInfo.Info).lookup(name('CreationDate')).decodeText(), 'D:20010203040506Z');
    assert.equal(parsed.context.lookup(parsed.context.trailerInfo.Info).lookup(name('ModDate')).decodeText(), 'D:20240229102030Z');
    assert.deepEqual(await document.save(), bytes);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('create/load updateMetadata defaults use construction time and preserve existing creator/creation date', async () => {
  await withClock(async now => {
    const traces = [];
    for (const implementation of [upstream, native]) {
      const trace = [];
      for (const options of [{}, { updateMetadata: true }, { updateMetadata: false }]) {
        const document = await implementation.PDFDocument.create(options);
        trace.push(report(document));
      }
      const source = await upstream.PDFDocument.create({ updateMetadata: false });
      source.addPage();
      source.setCreator('Original creator');
      source.setProducer('Original producer');
      source.setCreationDate(new Date('1999-01-02T03:04:05Z'));
      source.setModificationDate(new Date('2000-01-02T03:04:05Z'));
      const bytes = await source.save();
      for (const options of [{}, { updateMetadata: true }, { updateMetadata: false }]) {
        const document = await implementation.PDFDocument.load(bytes, options);
        trace.push(report(document));
        const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
        assert.deepEqual(report(parsed), report(document));
      }
      assert.equal(trace[0].ModificationDate, Math.floor(now / 1000) * 1000);
      assert.equal(trace[2].CreationDate, undefined);
      assert.equal(trace[3].Creator, 'Original creator');
      assert.equal(trace[3].CreationDate, Date.parse('1999-01-02T03:04:05Z'));
      traces.push(trace);
    }
    assert.deepEqual(traces[1], traces[0]);
  });
});

test('partial dates, timezone offsets and invalid calendar values match upstream date parsing', async () => {
  const values = ['D:2020', 'D:00010101', 'D:00991231', 'D:20240230235959Z', 'D:20241301', "D:20200101120000+05'45'", "D:20200101120000-03'30'", "D:20200101120000Z09'99'", "D:20200101120000+25'00'", 'invalid'];
  for (const [index, value] of values.entries()) {
    const source = await upstream.PDFDocument.create({ updateMetadata: false });
    source.addPage();
    source.getTitle();
    const info = source.context.lookup(source.context.trailerInfo.Info);
    const encoded = index % 2 ? upstream.PDFHexString.fromText(value) : upstream.PDFString.of(value);
    info.set(name('CreationDate'), encoded);
    info.set(name('ModDate'), encoded);
    const bytes = await source.save({ useObjectStreams: index % 2 === 0 });
    const results = [];
    for (const implementation of [upstream, native]) {
      const document = await implementation.PDFDocument.load(bytes, { updateMetadata: false });
      if (value === 'invalid') {
        assert.throws(() => document.getCreationDate());
        assert.throws(() => document.getModificationDate());
      } else results.push([document.getCreationDate().getTime(), document.getModificationDate().getTime()]);
      const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
      assert.equal(parsed.context.lookup(parsed.context.trailerInfo.Info).lookup(name('CreationDate')).decodeText(), value);
    }
    assert.deepEqual(results[1], results[0], value);
  }
});

test('wrong metadata types fail lazily in getters and leave unrelated Info entries intact', async () => {
  const source = await upstream.PDFDocument.create({ updateMetadata: false });
  source.addPage();
  source.getTitle();
  const info = source.context.lookup(source.context.trailerInfo.Info);
  info.set(name('Title'), upstream.PDFNumber.of(7));
  info.set(name('CreationDate'), upstream.PDFBool.True);
  info.set(name('Producer'), upstream.PDFNull);
  info.set(name('Subject'), source.context.register(upstream.PDFNull));
  info.set(name('Keywords'), source.context.obj(['wrong type']));
  info.set(name('Private'), source.context.obj({ Retained: 42 }));
  const input = await source.save();
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(input, { updateMetadata: false });
    for (const field of ['Title', 'CreationDate', 'Keywords']) assert.throws(() => document[`get${field}`]());
    assert.equal(document.getProducer(), undefined);
    assert.equal(document.getSubject(), undefined);
    document.setTitle('Repaired');
    const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
    const retained = parsed.context.lookup(parsed.context.trailerInfo.Info);
    assert.equal(parsed.getTitle(), 'Repaired');
    assert.equal(retained.lookup(name('Private')).lookup(name('Retained')).asNumber(), 42);
    assert.equal(retained.lookup(name('CreationDate')), upstream.PDFBool.True);
  }
});

test('direct/indirect Info and ViewerPreferences preserve aliases and unknown values on metadata edits', async () => {
  for (const indirect of [false, true]) {
    const source = await upstream.PDFDocument.create({ updateMetadata: false });
    source.addPage();
    source.setTitle('Before');
    const infoRef = source.context.trailerInfo.Info;
    const info = source.context.lookup(infoRef);
    info.set(name('Private'), upstream.PDFString.of('kept'));
    const preferences = source.context.obj({ HideToolbar: true, Direction: 'R2L', Private: 42 });
    const prefRef = indirect ? source.context.register(preferences) : preferences;
    source.catalog.set(name('ViewerPreferences'), prefRef);
    if (indirect) {
      source.catalog.set(name('InfoAlias'), infoRef);
      source.catalog.set(name('PrefsAlias'), prefRef);
    } else source.context.trailerInfo.Info = info;
    const input = await source.save();
    for (const implementation of [upstream, native]) {
      const document = await implementation.PDFDocument.load(input, { updateMetadata: false });
      document.setAuthor('Updated');
      document.setTitle('After', { showInWindowTitleBar: true });
      document.setTitle('Final', { showInWindowTitleBar: false });
      document.setLanguage('ar-SA');
      const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
      const current = parsed.context.lookup(parsed.context.trailerInfo.Info);
      assert.equal(current.lookup(name('Private')).decodeText(), 'kept');
      const prefs = parsed.catalog.getViewerPreferences();
      assert.equal(prefs.getDisplayDocTitle(), true);
      assert.equal(prefs.getHideToolbar(), true);
      assert.equal(prefs.getReadingDirection(), 'R2L');
      assert.equal(prefs.dict.lookup(name('Private')).asNumber(), 42);
      if (indirect) {
        assert.equal(parsed.context.trailerInfo.Info.toString(), infoRef.toString());
        assert.equal(parsed.catalog.lookup(name('InfoAlias')).lookup(name('Author')).decodeText(), 'Updated');
        assert.equal(parsed.catalog.lookup(name('PrefsAlias')).lookup(name('DisplayDocTitle')), upstream.PDFBool.True);
      } else {
        assert.ok(parsed.context.trailerInfo.Info instanceof upstream.PDFDict);
        assert.ok(parsed.catalog.get(name('ViewerPreferences')) instanceof upstream.PDFDict);
      }
    }
  }
});

test('copy includes creation/modification dates while leaving keywords and language uncopied like upstream', async () => {
  const traces = [];
  for (const implementation of [upstream, native]) {
    const source = await implementation.PDFDocument.create({ updateMetadata: false });
    source.addPage();
    source.setCreationDate(new Date('2001-02-03T04:05:06Z'));
    source.setModificationDate(new Date('2002-03-04T05:06:07Z'));
    source.setTitle('Copy');
    source.setCreator('Original');
    source.setProducer('Original producer');
    source.setKeywords(['not', 'copied']);
    source.setLanguage('vi');
    traces.push(report(await source.copy()));
  }
  assert.deepEqual(traces[1], traces[0]);
  assert.equal(traces[1].Keywords, undefined);
});

test('metadata-free documents stay metadata-free until a getter creates the Info dictionary', async () => {
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    document.addPage();
    let parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
    assert.equal(parsed.context.trailerInfo.Info, undefined);
    assert.equal(document.getAuthor(), undefined);
    parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
    assert.equal(parsed.context.lookup(parsed.context.trailerInfo.Info).keys().length, 0);
  }
  for (const value of [upstream.PDFNumber.of(7), upstream.PDFNull]) {
    const source = await upstream.PDFDocument.create({ updateMetadata: false });
    source.addPage();
    source.context.trailerInfo.Info = source.context.register(value);
    const input = await source.save();
    for (const implementation of [upstream, native]) {
      const document = await implementation.PDFDocument.load(input, { updateMetadata: false });
      assert.equal(document.getAuthor(), undefined);
      document.setAuthor('Normalized');
      const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
      assert.equal(parsed.getAuthor(), 'Normalized');
    }
  }
});

test('invalid metadata argument types are atomic and invalid Date objects retain upstream setter behavior', async () => {
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    document.addPage();
    document.setTitle('Keep');
    document.setTitle('Keep', null);
    const before = await document.save();
    for (const invalid of [() => document.setCreationDate('today'), () => document.setModificationDate(null), () => document.setLanguage(42), () => document.setTitle(null)]) {
      assert.throws(invalid);
      if (implementation === native) assert.deepEqual(await document.save(), before);
    }
    document.setCreationDate(new Date(NaN));
    assert.throws(() => document.getCreationDate());
  }
});
