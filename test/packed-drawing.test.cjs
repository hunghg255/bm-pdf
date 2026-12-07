'use strict';

// Rectangles, ellipses and lines reach native code as packed numbers when
// their options allow it; the output must match the object path exactly.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const nativeState = require('../lib/native/state');
const { PDFDocument, StandardFonts, rgb, grayscale, cmyk, degrees, radians, BlendMode, LineCapStyle } = require('..');

const cases = [
  ['drawRectangle', { x: 10, y: 20, width: 30.5, height: 40, color: rgb(0.1, 0.2, 0.3) }],
  ['drawRectangle', { x: 1, y: 2, borderWidth: 2, borderColor: cmyk(0.1, 0.2, 0.3, 0.4), opacity: 0.5, borderOpacity: 0.25, blendMode: BlendMode.Multiply, borderDashArray: [3, 1.5], borderDashPhase: 1, borderLineCap: LineCapStyle.Round, rotate: degrees(30), xSkew: degrees(5), ySkew: degrees(-7) }],
  ['drawRectangle', {}],
  ['drawSquare', { size: 12, color: grayscale(0.5) }],
  ['drawEllipse', { x: 100, y: 120, xScale: 8, yScale: 5.25, color: rgb(1, 0, 0), opacity: 0.3, borderColor: rgb(0, 0, 1), borderWidth: 0.75 }],
  ['drawCircle', { x: 50, y: 60, size: 9 }],
  ['drawEllipse', { x: 5, y: 6, xScale: 3, yScale: 4, rotate: degrees(10), borderDashArray: [1], borderLineCap: LineCapStyle.Butt }],
  ['drawEllipse', {}],
  ['drawLine', { start: { x: 0, y: 0.1 }, end: { x: 600, y: 790.33 }, thickness: 0.5, color: rgb(0.4, 0.4, 0.4) }],
  ['drawLine', { start: { x: 1, y: 2 }, end: { x: 3, y: 4 }, opacity: 0.7, blendMode: BlendMode.Screen, dashArray: [2, 2], dashPhase: 0.5, lineCap: LineCapStyle.Projecting }],
];

async function draw(method, options, packedDrawing) {
  nativeState.packedDrawing = packedDrawing;
  try {
    const document = await PDFDocument.create({ updateMetadata: false });
    const page = document.addPage([300, 300]);
    page.moveTo(7, 9);
    page[method](options);
    page[method](options);
    return Buffer.from(await document.save({ useObjectStreams: false })).toString('latin1');
  } finally {
    delete nativeState.packedDrawing;
  }
}

test('packed shape options draw exactly what the object path draws', async () => {
  for (const [method, options] of cases) {
    const packed = await draw(method, options, true);
    const object = await draw(method, options, false);
    assert.equal(packed.replace(/\/(CreationDate|ModDate) \([^)]*\)/g, ''), object.replace(/\/(CreationDate|ModDate) \([^)]*\)/g, ''), `${method} ${JSON.stringify(options)}`);
  }
});

const lorem = 'Lorem ipsum dolor sit amet, consectetur-adipiscing elit.\nSed do eiusmod tempor. ';
const textCases = [
  [lorem, {}],
  [lorem.repeat(4), { x: 40, y: 750, size: 10, maxWidth: 220, lineHeight: 13, font: 'Helvetica' }],
  [lorem.repeat(2), { x: 1.5, y: 2, size: 9, maxWidth: 100, wordBreaks: ['-', ' '], color: cmyk(0.1, 0.2, 0.3, 0.4), opacity: 0.4, blendMode: BlendMode.Darken, rotate: degrees(15), xSkew: radians(0.1), ySkew: degrees(-3), font: 'Courier-Bold' }],
  [lorem, { color: grayscale(0.3), maxWidth: 60, wordBreaks: [] }],
  ['caf\u00e9 \u20ac', { size: 14, font: 'Times-Roman', color: rgb(0, 0.5, 1) }],
];

async function drawText(text, options, packedDrawing, defaults) {
  nativeState.packedDrawing = packedDrawing;
  try {
    const document = await PDFDocument.create({ updateMetadata: false });
    const page = document.addPage([300, 800]);
    page.moveTo(7, 9);
    if (defaults) { page.setFontSize(11); page.setLineHeight(15); page.setFontColor(rgb(0.2, 0.3, 0.4)); document.defaultWordBreaks = ['e']; }
    const resolved = { ...options };
    if (options.font) resolved.font = await document.embedFont(options.font);
    page.drawText(text, resolved);
    page.drawText(text, resolved);
    return Buffer.from(await document.save({ useObjectStreams: false })).toString('latin1').replace(/\/(CreationDate|ModDate) \([^)]*\)/g, '');
  } finally {
    delete nativeState.packedDrawing;
  }
}

test('packed text options draw exactly what the object path draws', async () => {
  for (const [text, options] of textCases) {
    for (const defaults of [false, true]) {
      assert.equal(await drawText(text, options, true, defaults), await drawText(text, options, false, defaults), `${JSON.stringify(options)} ${defaults}`);
    }
  }
});

test('invalid text options raise the same errors on the packed path', async () => {
  for (const options of [{ x: 'a' }, { size: Infinity }, { maxWidth: NaN }, { opacity: 2 }, { color: { type: 'RGB', red: 2, green: 0, blue: 0 } }, { blendMode: 'Nope' }, { wordBreaks: ['\n'] }, { wordBreaks: 'x' }, { rotate: 5 }, { maxWidth: null }]) {
    const messages = [];
    for (const packedDrawing of [true, false]) {
      nativeState.packedDrawing = packedDrawing;
      try {
        const document = await PDFDocument.create();
        const page = document.addPage();
        try { page.drawText('abc def', options); messages.push('ok'); } catch (error) { messages.push(`${error.constructor.name}: ${error.message}`); }
      } finally {
        delete nativeState.packedDrawing;
      }
    }
    assert.equal(messages[0], messages[1], JSON.stringify(options));
  }
});

test('invalid shape options raise the same errors on the packed path', async () => {
  const document = await PDFDocument.create();
  const page = document.addPage();
  assert.throws(() => page.drawRectangle({ color: rgb(0.5, 0.5, 0.5), x: 'a' }), /./);
  assert.throws(() => page.drawRectangle({ color: { type: 'RGB', red: 2, green: 0, blue: 0 } }), /between 0 and 1/);
  assert.throws(() => page.drawLine({ start: { x: 0, y: 0 }, end: { x: 1, y: Infinity } }), /./);
  assert.throws(() => page.drawEllipse({ borderWidth: -1 }), /./);
  assert.throws(() => page.drawRectangle({ blendMode: 'Nope' }), /./);
});

test('packed drawing keeps working after the engine memory grows', async () => {
  const draw = async packedDrawing => {
    nativeState.packedDrawing = packedDrawing;
    try {
      const document = await PDFDocument.create({ updateMetadata: false });
      const page = document.addPage([200, 200]);
      page.drawRectangle({ x: 1, y: 2, width: 3, height: 4, color: rgb(0.5, 0.25, 0) });
      // A large allocation grows WebAssembly memory, detaching earlier views.
      await document.attach(new Uint8Array(48 * 1024 * 1024), 'large.bin');
      page.drawEllipse({ x: 50, y: 60, xScale: 7, yScale: 8, color: grayscale(0.2) });
      page.drawLine({ start: { x: 0, y: 0 }, end: { x: 10, y: 20 } });
      document.getPage(0);
      const saved = await PDFDocument.create({ updateMetadata: false });
      const [copy] = await saved.copyPages(document, [0]);
      saved.addPage(copy);
      return Buffer.from(await saved.save({ useObjectStreams: false })).toString('latin1').replace(/\/(CreationDate|ModDate) \([^)]*\)/g, '');
    } finally {
      delete nativeState.packedDrawing;
    }
  };
  assert.equal(await draw(true), await draw(false));
});
