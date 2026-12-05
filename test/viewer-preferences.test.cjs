'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');
const name = upstream.PDFName.of;
const methods = ['HideToolbar', 'HideMenubar', 'HideWindowUI', 'FitWindow', 'CenterWindow', 'DisplayDocTitle', 'PickTrayByPDFSize', 'NonFullScreenPageMode', 'ReadingDirection', 'PrintScaling', 'Duplex', 'NumCopies', 'PrintPageRange'];
const report = preferences => Object.fromEntries(methods.map(method => [method, preferences[`get${method}`]() ]));

test('viewer preference defaults, every setter and enums round-trip against upstream', async () => {
  mkdirSync('test-output', { recursive: true });
  const reports = [];
  for (const [label, implementation] of [['upstream', upstream], ['native', native]]) {
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    document.addPage();
    assert.equal(document.catalog.getViewerPreferences(), undefined);
    const preferences = document.catalog.getOrCreateViewerPreferences();
    assert.ok(preferences instanceof implementation.ViewerPreferences);
    const states = [report(preferences)];
    for (const value of [true, false, true]) {
      for (const method of methods.slice(0, 7)) preferences[`set${method}`](value);
      states.push(report(document.catalog.getViewerPreferences()));
    }
    for (const method of ['NonFullScreenPageMode', 'ReadingDirection', 'PrintScaling', 'Duplex']) {
      assert.deepEqual(implementation[method], upstream[method]);
      for (const value of Object.values(implementation[method])) {
        preferences[`set${method}`](value);
        states.push(report(preferences));
      }
    }
    preferences.setNumCopies(999);
    preferences.setPrintPageRange([{ start: 4, end: 2 }, { start: -1.5, end: 8.25 }, { start: 4, end: 4 }]);
    states.push(report(preferences));
    preferences.setPrintPageRange([]);
    states.push(report(preferences));
    preferences.setPrintPageRange({ start: 0, end: 3 });
    document.setTitle('Viewer preferences', { showInWindowTitleBar: true });
    preferences.setDisplayDocTitle(false);
    document.setTitle('Preserve false', { showInWindowTitleBar: false });
    states.push(report(preferences));
    const bytes = await document.save();
    writeFileSync(`test-output/viewer-preferences-${label}.pdf`, bytes);
    const parsed = await upstream.PDFDocument.load(bytes, { updateMetadata: false });
    const reopened = await implementation.PDFDocument.load(bytes, { updateMetadata: false });
    assert.deepEqual(report(parsed.catalog.getViewerPreferences()), states.at(-1));
    assert.deepEqual(report(reopened.catalog.getViewerPreferences()), states.at(-1));
    reports.push(states);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('direct and indirect viewer preferences preserve aliases and private keys', async () => {
  for (const indirect of [false, true]) {
    const source = await upstream.PDFDocument.create({ updateMetadata: false });
    source.addPage();
    const dictionary = source.context.obj({ HideToolbar: true, PrivateKey: 'Preserved', NumCopies: source.context.register(upstream.PDFNumber.of(8)) });
    const value = indirect ? source.context.register(dictionary) : dictionary;
    source.catalog.set(name('ViewerPreferences'), value);
    if (indirect) source.catalog.set(name('PrivateAlias'), value);
    const input = await source.save();
    const reports = [];
    for (const implementation of [upstream, native]) {
      const document = await implementation.PDFDocument.load(input, { updateMetadata: false });
      const first = document.catalog.getViewerPreferences();
      const second = document.catalog.getOrCreateViewerPreferences();
      second.setReadingDirection(implementation.ReadingDirection.R2L);
      first.setNumCopies(7);
      assert.equal(second.getNumCopies(), 7);
      assert.equal(first.getHideToolbar(), true);
      const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
      const preferences = parsed.catalog.ViewerPreferences();
      assert.equal(preferences.lookup(name('PrivateKey')).decodeText(), 'Preserved');
      assert.equal(parsed.catalog.get(name('ViewerPreferences')) instanceof upstream.PDFRef, indirect);
      if (indirect) assert.equal(parsed.catalog.get(name('ViewerPreferences')), parsed.catalog.get(name('PrivateAlias')));
      reports.push(report(parsed.catalog.getViewerPreferences()));
    }
    assert.deepEqual(reports[1], reports[0]);
  }
});

test('wrong primitive types, unknown names and null preferences use upstream defaults', async () => {
  const source = await upstream.PDFDocument.create({ updateMetadata: false });
  source.addPage();
  source.catalog.set(name('ViewerPreferences'), source.context.obj({ HideToolbar: 12, HideMenubar: 'true', PickTrayByPDFSize: null, NonFullScreenPageMode: 'Unknown', Direction: false, PrintScaling: 'Unknown', Duplex: 'Unknown', NumCopies: 'invalid', PrintPageRange: 3 }));
  const bytes = await source.save();
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(bytes, { updateMetadata: false });
    reports.push(report(document.catalog.getViewerPreferences()));
  }
  assert.deepEqual(reports[1], reports[0]);
  for (const raw of [upstream.PDFNull, upstream.PDFRef.of(9999)]) {
    source.catalog.set(name('ViewerPreferences'), raw);
    const input = await source.save();
    for (const implementation of [upstream, native]) {
      const document = await implementation.PDFDocument.load(input, { updateMetadata: false });
      assert.equal(document.catalog.getViewerPreferences(), undefined);
      assert.equal(document.catalog.getOrCreateViewerPreferences().getNumCopies(), 1);
    }
  }
});

test('invalid enum, copies and range setters do not change preferences', async () => {
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create({ updateMetadata: false });
    const preferences = document.catalog.getOrCreateViewerPreferences();
    const before = report(preferences);
    for (const method of ['NonFullScreenPageMode', 'ReadingDirection', 'PrintScaling', 'Duplex']) {
      for (const value of ['invalid', 0, null, undefined]) assert.throws(() => preferences[`set${method}`](value));
    }
    for (const value of [0, -1, 1.5, Infinity, NaN, '2']) assert.throws(() => preferences.setNumCopies(value));
    for (const value of [{ start: '0', end: 3 }, { start: 0 }, null]) assert.throws(() => preferences.setPrintPageRange(value));
    assert.deepEqual(report(preferences), before);
  }
});

test('indirect print ranges and large copy counts retain source numeric behavior', async () => {
  const source = await upstream.PDFDocument.create({ updateMetadata: false });
  source.addPage();
  const numbers = [-1.5, 8.25, 4, 2].map(value => source.context.register(upstream.PDFNumber.of(value)));
  const range = source.context.register(source.context.obj(numbers));
  const dictionary = source.context.obj({ PrintPageRange: range, NumCopies: -3.5 });
  source.catalog.set(name('ViewerPreferences'), source.context.register(dictionary));
  const input = await source.save();
  const states = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.load(input, { updateMetadata: false });
    const preferences = document.catalog.getViewerPreferences();
    assert.deepEqual(preferences.getPrintPageRange(), [{ start: -1.5, end: 8.25 }, { start: 4, end: 2 }]);
    assert.equal(preferences.getNumCopies(), -3.5);
    preferences.setNumCopies(1e100);
    const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
    states.push(report(parsed.catalog.getViewerPreferences()));
  }
  assert.deepEqual(states[1], states[0]);
});

test('malformed loaded preference dictionaries and ranges throw without mutation', async () => {
  for (const object of [42, { PrintPageRange: [0] }, { PrintPageRange: [0, 'wrong'] }]) {
    const source = await upstream.PDFDocument.create({ updateMetadata: false });
    source.addPage();
    source.catalog.set(name('ViewerPreferences'), source.context.obj(object));
    const input = await source.save();
    for (const implementation of [upstream, native]) {
      const document = await implementation.PDFDocument.load(input, { updateMetadata: false });
      const before = implementation === native ? document._native.save() : undefined;
      if (object === 42) assert.throws(() => document.catalog.getOrCreateViewerPreferences());
      else assert.throws(() => document.catalog.getViewerPreferences().getPrintPageRange());
      if (implementation === native) assert.deepEqual(document._native.save(), before);
    }
  }
});
