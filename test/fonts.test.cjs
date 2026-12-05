'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const upstream = require('pdf-lib');
const native = require('..');

test('all 14 standard fonts match upstream character sets, encoding, metrics and kerning', async () => {
  const document = await native.PDFDocument.create();
  const original = await upstream.PDFDocument.create();
  for (const name of Object.values(native.StandardFonts)) {
    const font = await document.embedFont(name);
    const reference = await original.embedFont(name);
    assert.deepEqual(font.getCharacterSet(), reference.getCharacterSet(), name);
    const text = String.fromCodePoint(...font.getCharacterSet());
    assert.equal(font.encodeText(text).toString(), reference.encodeText(text).toString(), name);
    for (const size of [0, 12, 24.5, -2]) {
      assert.equal(font.widthOfTextAtSize(text, size), reference.widthOfTextAtSize(text, size), name);
      assert.equal(font.heightAtSize(size), reference.heightAtSize(size), name);
      assert.equal(font.heightAtSize(size, { descender: false }), reference.heightAtSize(size, { descender: false }), name);
    }
    assert.equal(font.sizeAtHeight(18), reference.sizeAtHeight(18), name);
    const points = font.getCharacterSet();
    for (let index = 0; index < points.length; index++) {
      const pair = String.fromCodePoint(points[index], points[(index * 31 + 7) % points.length]);
      assert.equal(font.widthOfTextAtSize(pair, 18), reference.widthOfTextAtSize(pair, 18), `${name}: ${pair}`);
    }
    if (name !== 'Symbol' && name !== 'ZapfDingbats') {
      for (const text of ['AVATAR', 'To Wa', 'Hello café € —']) assert.equal(font.widthOfTextAtSize(text, 25), reference.widthOfTextAtSize(text, 25));
    }
    assert.throws(() => font.encodeText('😀'));
    await font.embed();
  }
});

test('vendored font and encoding payloads reproduce from pinned source data', () => {
  const names = [...Object.values(native.StandardFonts), 'encoding:WinAnsi', 'encoding:Symbol', 'encoding:ZapfDingbats'];
  for (const name of names) {
    const generated = execFileSync(process.execPath, ['scripts/generate-standard-fonts.cjs', name], { encoding: 'utf8' });
    const file = name.replace('encoding:', 'encoding-');
    assert.equal(readFileSync(`src/font-data/${file}.b64`, 'utf8').trim(), generated, name);
  }
});

async function encodedLines(implementation, text, options = {}, configure = () => {}) {
  const document = await implementation.PDFDocument.create();
  const page = document.addPage();
  configure(document, page);
  page.drawText(text, options);
  const parsed = await upstream.PDFDocument.load(await document.save());
  const streams = parsed.getPage(0).node.Contents().asArray().map(ref => Buffer.from(upstream.decodePDFRawStream(parsed.context.lookup(ref)).decode()).toString('latin1')).join('\n');
  return [...streams.matchAll(/<([0-9A-Fa-f]*)> Tj/g)].map(match => match[1].toUpperCase());
}

test('native text cleaning, maxWidth wrapping and literal word breaks match upstream line encoding', async () => {
  const cases = [
    ['AVATAR To Wa a longwordwithoutbreaks', { maxWidth: 90, size: 18 }],
    ['hello  world \n\nnext\r\nline\tend\b\v\u0085\u2028\u2029', {}],
    ['hello  world \n\nnext\r\nline\tend\b\v', { maxWidth: 50, size: 12 }],
    ['alpha--beta--gamma word', { maxWidth: 60, wordBreaks: ['--', ' '] }],
    ['a.b.c.d....text', { maxWidth: 30, wordBreaks: ['.'] }],
    ['AVATAR To Wa', { maxWidth: 30, wordBreaks: [''] }],
    ['no splitting at spaces', { maxWidth: 10, wordBreaks: [] }],
    ['', { maxWidth: 0 }],
    ['', {}],
    ['a b c', { maxWidth: -1 }],
    ['a b c', { maxWidth: 0 }],
    ['first\fsecond\nthird', {}],
    ['left right', { maxWidth: 40, size: 0, lineHeight: 0 }],
  ];
  for (const [text, options] of cases) assert.deepEqual(await encodedLines(native, text, options), await encodedLines(upstream, text, options), JSON.stringify([text, options]));
  const configure = (document, page) => { document.defaultWordBreaks = ['-']; page.setFontSize(12); };
  assert.deepEqual(await encodedLines(native, 'long-word-word', { maxWidth: 40 }, configure), await encodedLines(upstream, 'long-word-word', { maxWidth: 40 }, configure));
});

test('Symbol and ZapfDingbats render through native encoding without WinAnsi override', async () => {
  const document = await native.PDFDocument.create();
  const page = document.addPage();
  const symbol = document.embedStandardFont(native.StandardFonts.Symbol);
  const dingbats = document.embedStandardFont(native.StandardFonts.ZapfDingbats);
  page.drawText('αβγ ∑ ∞', { font: symbol, x: 20, y: 300 });
  page.drawText('✂✈✓', { font: dingbats, x: 20, y: 200 });
  const parsed = await upstream.PDFDocument.load(await document.save());
  const fonts = parsed.getPage(0).node.Resources().lookup(upstream.PDFName.of('Font'));
  const byBase = new Map(fonts.keys().map(key => { const font = fonts.lookup(key); return [font.get(upstream.PDFName.of('BaseFont')).asString(), font]; }));
  assert.deepEqual([...byBase.keys()].sort(), ['/Symbol', '/ZapfDingbats']);
  for (const font of byBase.values()) assert.equal(font.get(upstream.PDFName.of('Encoding')), undefined);
  const copied = await document.copy();
  copied.getPage(0).drawText('α', { font: copied.embedStandardFont(native.StandardFonts.Symbol) });
  assert.equal((await upstream.PDFDocument.load(await copied.save())).getPageCount(), 1);
});

test('failed wrapping and encoding leave content and graphics state unchanged', async () => {
  const document = await native.PDFDocument.create();
  const page = document.addPage();
  const before = await document.save();
  for (const options of [{ wordBreaks: ['\n'], maxWidth: 40, opacity: 0.5 }, { maxWidth: 40, opacity: 0.5 }]) {
    assert.throws(() => page.drawText('hello 中文', options));
    assert.deepEqual(await document.save(), before);
  }
});

test('all standard-font custom names preserve original metrics and emitted aliases like upstream', async () => {
  const reports = [];
  for (const implementation of [upstream, native]) {
    const document = await implementation.PDFDocument.create();
    const page = document.addPage();
    const report = [];
    for (const [index, standard] of Object.values(implementation.StandardFonts).entries()) {
      const alias = `Alias ${index} /#`;
      const font = index % 2 ? await document.embedFont(standard, { customName: alias }) : document.embedStandardFont(standard, alias);
      const points = font.getCharacterSet();
      const text = String.fromCodePoint(points[10], points[11]);
      report.push([font.name, points, font.encodeText(text).toString(), font.widthOfTextAtSize(text, 20), font.heightAtSize(18), font.sizeAtHeight(15)]);
      page.drawText(text, { font, x: 20, y: 20 + index * 30 });
    }
    const parsed = await upstream.PDFDocument.load(await document.save());
    const dictionaries = parsed.getPage(0).node.Resources().lookup(upstream.PDFName.of('Font')).entries().map(([, reference]) => parsed.context.lookup(reference));
    for (const index of Array.from({ length: 14 }, (_, index) => index)) {
      const font = dictionaries.find(value => value.get(upstream.PDFName.of('BaseFont'))?.decodeText() === `Alias ${index} /#`);
      assert.ok(font);
      assert.equal(font.get(upstream.PDFName.of('Subtype')).toString(), '/Type1');
      assert.equal(font.get(upstream.PDFName.of('Encoding'))?.toString(), index < 12 ? '/WinAnsiEncoding' : undefined);
    }
    if (implementation === native) {
      const before = await document.save();
      assert.throws(() => document.embedStandardFont(implementation.StandardFonts.Courier, 123));
      assert.deepEqual(await document.save(), before);
    }
    reports.push(report);
  }
  assert.deepEqual(reports[1], reports[0]);
});

test('standard aliases retain identity through copy/load and coexist with custom fonts', async () => {
  const { provider } = require('./custom-font-provider.cjs');
  const document = await native.PDFDocument.create();
  const fixture = provider('ttf');
  document.registerFontkit(fixture.kit);
  const first = await document.embedFont(fixture.data);
  const alias = document.embedStandardFont(native.StandardFonts.Helvetica, 'First Alias');
  const second = await document.embedFont(fixture.data, { subset: true });
  const page = document.addPage();
  page.drawText('office', { font: first });
  page.drawText('office', { font: second, y: 30 });
  page.drawText('Alias', { font: alias, y: 60 });
  const loaded = await native.PDFDocument.load(await (await document.copy()).save());
  loaded.getPage(0).drawText('Loaded', { font: loaded.embedStandardFont(native.StandardFonts.Courier, 'Loaded Alias'), y: 90 });
  const parsed = await upstream.PDFDocument.load(await loaded.save());
  const dictionaries = parsed.getPage(0).node.Resources().lookup(upstream.PDFName.of('Font')).entries().map(([, reference]) => parsed.context.lookup(reference));
  assert.ok(dictionaries.some(font => font.get(upstream.PDFName.of('BaseFont'))?.decodeText() === 'First Alias'));
  assert.ok(dictionaries.some(font => font.get(upstream.PDFName.of('BaseFont'))?.decodeText() === 'Loaded Alias'));
  assert.equal(dictionaries.filter(font => font.get(upstream.PDFName.of('Subtype'))?.toString() === '/Type0').length, 2);
});

test('standard alias render fixtures retain Latin and Symbol encoding', async () => {
  mkdirSync('test-output', { recursive: true });
  for (const [label, implementation] of [['native', native], ['upstream', upstream]]) {
    const document = await implementation.PDFDocument.create();
    const page = document.addPage([300, 200]);
    page.drawText('Aliases office AVATAR', { x: 20, y: 150, size: 16, font: document.embedStandardFont(implementation.StandardFonts.Courier, 'Courier') });
    page.drawText('αβγ', { x: 20, y: 100, size: 20, font: await document.embedFont(implementation.StandardFonts.Symbol, { customName: 'Symbol' }) });
    writeFileSync(`test-output/font-aliases-${label}.pdf`, await document.save());
  }
});
