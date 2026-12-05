'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const upstream = require('pdf-lib');
const native = require('..');
const { provider } = require('./custom-font-provider.cjs');

function compare(actual, expected, location = 'layout') {
  if (expected instanceof upstream.PDFHexString) {
    assert.ok(actual instanceof native.PDFHexString, location);
    assert.deepEqual(actual.asBytes(), expected.asBytes(), location);
  } else if (typeof expected === 'number') {
    if (!Number.isFinite(expected) || location.endsWith('.fontSize')) assert.ok(Object.is(actual, expected), location);
    else assert.ok(Math.abs(actual - expected) <= Math.max(1, Math.abs(expected)) * 1e-10, `${location}: ${actual} != ${expected}`);
  } else if (expected && typeof expected === 'object') {
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), location);
    for (const key of Object.keys(expected)) compare(actual[key], expected[key], `${location}.${key}`);
  } else assert.equal(actual, expected, location);
}

async function fonts(name = 'Helvetica') {
  const source = await upstream.PDFDocument.create({ updateMetadata: false });
  const target = await native.PDFDocument.create({ updateMetadata: false });
  return [target.embedStandardFont(name), source.embedStandardFont(name)];
}

function metricFont(implementation, calls = []) {
  return {
    widthOfTextAtSize(text, size) { calls.push(['width', text, size]); return text.length * size * 0.5; },
    heightAtSize(size, options) { calls.push(['height', size, options]); return size * (options?.descender === false ? 0.7 : 1); },
    encodeText(text) {
      calls.push(['encode', text]);
      const hex = Array.from({ length: text.length }, (_, index) => text.charCodeAt(index).toString(16).padStart(4, '0')).join('');
      return implementation.PDFHexString.of(hex);
    },
  };
}

test('text utilities preserve UTF16, control characters and source index semantics', () => {
  const texts = ['', 'one\t two\b\v\u0085\u2028\u2029', '\n\r\n\f\v', 'A\u{1f9ea}B', '\ud800x\udfff', '\ud800\udc00', '  a  b\n \n'];
  assert.deepEqual(native.newlineChars, upstream.newlineChars);
  assert.deepEqual(native.escapedNewlineChars, upstream.escapedNewlineChars);
  for (const text of texts) {
    assert.equal(native.cleanText(text), upstream.cleanText(text));
    assert.deepEqual(native.lineSplit(text), upstream.lineSplit(text));
    assert.equal(native.mergeLines(text), upstream.mergeLines(text));
    assert.deepEqual(native.charSplit(text), upstream.charSplit(text));
    for (const index of [-2, -1, 0, 0.5, 1, 2, text.length - 1, text.length, NaN, Infinity]) assert.deepEqual(native.charAtIndex(text, index), upstream.charAtIndex(text, index));
  }
  for (const value of [null, undefined, 1, '\n', '\f', '\r', '\v', '\r\n', 'a']) assert.equal(native.isNewlineChar(value), upstream.isNewlineChar(value));
  const large = 'a\t\ud800'.repeat(25000);
  assert.equal(native.cleanText(large), upstream.cleanText(large));
  assert.equal(native.cleanText(new String('A\tB')), upstream.cleanText(new String('A\tB')));
  for (const value of [null, undefined, 42]) assert.throws(() => native.cleanText(value), TypeError);
});

test('single-line layouts expose complete positions, encoded objects and bounds for all standard fonts', async () => {
  for (const name of Object.values(native.StandardFonts)) {
    const [actualFont, expectedFont] = await fonts(name);
    const text = name === 'Symbol' ? '\u03b1\u03b2 \u0393' : name === 'ZapfDingbats' ? '\u2701\u2702\u2703' : 'AVATAR\tone\ntwo';
    for (const alignment of [0, 1, 2, 99]) for (const fontSize of [undefined, 0, 12, 500]) {
      const bounds = { x: -12, y: 17, width: 140, height: 55 };
      const options = { alignment, fontSize, bounds };
      const expected = upstream.layoutSinglelineText(text, { ...options, font: expectedFont });
      const actual = native.layoutSinglelineText(text, { ...options, font: actualFont });
      compare(actual, expected);
      assert.deepEqual(bounds, { x: -12, y: 17, width: 140, height: 55 });
    }
  }
});

test('multiline layouts cover all five upstream layout-spec scenarios across font sizes 4 through 500', async () => {
  const [actualFont, expectedFont] = await fonts();
  const text = 'Super Mario Bros.';
  for (let size = 4; size <= 500; size++) {
    const width = expectedFont.widthOfTextAtSize(text, size);
    const height = expectedFont.heightAtSize(size);
    for (const [content, bounds, count] of [
      [text, { x: 0, y: 0, width, height }, 1],
      [text, { x: 0, y: 0, width: width / 2, height: height * 2 }, 2],
      [[text, '', 'Boop'].join('\n'), { x: 0, y: 0, width, height }, 3],
    ]) {
      const expected = upstream.layoutMultilineText(content, { alignment: 0, bounds, font: expectedFont });
      const actual = native.layoutMultilineText(content, { alignment: 0, bounds, font: actualFont });
      assert.equal(expected.lines.length, count);
      compare(actual, expected, `size${size}`);
    }
  }
  for (const bounds of [
    { x: 0, y: 0, width: expectedFont.widthOfTextAtSize(text, 12) * 2, height: expectedFont.heightAtSize(12) },
    { x: 0, y: 0, width: Number.MAX_VALUE, height: Number.MAX_VALUE },
  ]) {
    const expected = upstream.layoutMultilineText(text, { alignment: 0, bounds, font: expectedFont });
    const actual = native.layoutMultilineText(text, { alignment: 0, bounds, font: actualFont });
    compare(actual, expected);
    assert.equal(actual.lines.length, 1);
    if (bounds.width === Number.MAX_VALUE) assert.equal(actual.fontSize, 500);
  }
});

test('multiline wrapping, whitespace and overflow bounds retain source behavior', async () => {
  const [actualFont, expectedFont] = await fonts();
  for (const text of ['', '  leading  words trailing  ', 'a\n\nb\r\n\fc', 'unbreakableword', 'a b c d e']) {
    for (const alignment of [0, 1, 2]) for (const width of [-10, 0, 18, 300]) {
      const bounds = { x: 10, y: -20, width, height: 9 };
      const options = { alignment, fontSize: 12, bounds };
      compare(native.layoutMultilineText(text, { ...options, font: actualFont }), upstream.layoutMultilineText(text, { ...options, font: expectedFont }));
    }
  }
});

test('combed layouts preserve UTF16 length checks, whole-line cell text and empty cells', () => {
  for (const text of ['', 'AB', '  A', 'A\nB', '\u{1f9ea}', 'x\ud800']) {
    for (const cellCount of [upstream.mergeLines(upstream.cleanText(text)).length, text.length + 2]) for (const fontSize of [undefined, 0, 12]) {
      const options = { cellCount, fontSize, bounds: { x: 5, y: 7, width: 80, height: 25 } };
      compare(native.layoutCombedText(text, { ...options, font: metricFont(native) }), upstream.layoutCombedText(text, { ...options, font: metricFont(upstream) }));
    }
  }
  for (const bounds of [{ x: 0, y: 0, width: -10, height: -10 }, { x: 1, y: 2, width: 0, height: 0 }]) {
    compare(native.layoutCombedText('a', { cellCount: 2.5, bounds, font: metricFont(native) }), upstream.layoutCombedText('a', { cellCount: 2.5, bounds, font: metricFont(upstream) }));
  }
  const options = { cellCount: 1, bounds: { x: 0, y: 0, width: 80, height: 25 } };
  let expected;
  try { upstream.layoutCombedText('\u{1f9ea}', { ...options, font: metricFont(upstream) }); } catch (failure) { expected = failure; }
  assert.throws(() => native.layoutCombedText('\u{1f9ea}', { ...options, font: metricFont(native) }), failure => failure instanceof native.CombedTextLayoutError && failure.message === expected.message);
});

test('public layout callbacks, encoding identity and failures match the supplied font contract', () => {
  for (const method of ['layoutSinglelineText', 'layoutMultilineText', 'layoutCombedText']) {
    const calls = [[], []];
    const options = { alignment: 1, cellCount: 12, bounds: { x: 3, y: 8, width: 30, height: 20 } };
    const expected = upstream[method]('one two', { ...options, font: metricFont(upstream, calls[0]) });
    const actual = native[method]('one two', { ...options, font: metricFont(native, calls[1]) });
    compare(actual, expected);
    assert.deepEqual(calls[1], calls[0]);
    const failure = new Error('Encoding failed');
    const font = metricFont(native);
    font.encodeText = () => { throw failure; };
    assert.throws(() => native[method]('x', { ...options, fontSize: 12, font }), caught => caught === failure);
  }
  const encoded = native.PDFHexString.of('ABCD');
  const font = metricFont(native);
  font.encodeText = () => encoded;
  const result = native.layoutSinglelineText('x', { font, fontSize: 12, alignment: 0, bounds: { x: 0, y: 0, width: 20, height: 20 } });
  assert.equal(result.line.encoded, encoded);
  for (const method of ['layoutMultilineText', 'layoutCombedText']) {
    const outputs = [];
    for (const implementation of [upstream, native]) {
      const bounds = { x: 0, y: 0, width: 40, height: 20 };
      const mutableFont = metricFont(implementation);
      const encode = mutableFont.encodeText;
      mutableFont.encodeText = text => { bounds.x += 2; bounds.width += 3; return encode(text); };
      const width = mutableFont.widthOfTextAtSize;
      mutableFont.widthOfTextAtSize = (text, size) => { bounds.width += 1; return width(text, size); };
      outputs.push(implementation[method]('a b', { font: mutableFont, fontSize: method === 'layoutCombedText' ? 0 : 12, cellCount: 5, alignment: 2, bounds }));
    }
    compare(outputs[1], outputs[0]);
  }
});

test('public layouts retain TTF/CFF full/subset font encoding and flushable native programs', async () => {
  for (const kind of ['ttf', 'cff']) for (const subset of [false, true]) {
    const results = [];
    for (const implementation of [upstream, native]) {
      const { kit, data } = provider(kind);
      const document = await implementation.PDFDocument.create({ updateMetadata: false });
      document.registerFontkit(kit);
      const font = await document.embedFont(data, { subset });
      const options = { font, fontSize: 12, alignment: 2, bounds: { x: 3, y: 8, width: 50, height: 40 } };
      const layouts = [implementation.layoutSinglelineText('office', options), implementation.layoutMultilineText('office AVATAR', options)];
      if (!subset) layouts.push(implementation.layoutCombedText('office', { ...options, cellCount: 8 }));
      document.addPage().drawText('office AVATAR', { font });
      const parsed = await upstream.PDFDocument.load(await document.save(), { updateMetadata: false });
      const dictionary = parsed.context.lookup(upstream.PDFRef.of(font.ref.objectNumber, font.ref.generationNumber));
      assert.equal(dictionary.lookup(upstream.PDFName.of('Subtype')).toString(), '/Type0');
      results.push(layouts);
    }
    compare(results[1], results[0]);
  }
});
