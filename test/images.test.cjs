'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');
const upstream = require('pdf-lib');
const native = require('..');
const { makePng, chunk } = require('./image-fixtures.cjs');

function images(document) {
  return document.context.enumerateIndirectObjects().filter(([, value]) => value instanceof upstream.PDFRawStream && value.dict.get(upstream.PDFName.of('Subtype'))?.toString() === '/Image');
}

async function decodedPng(implementation, bytes) {
  const document = await implementation.PDFDocument.create();
  const image = await document.embedPng(bytes);
  document.addPage().drawImage(image);
  const parsed = await upstream.PDFDocument.load(await document.save());
  const main = images(parsed).find(([, value]) => value.dict.get(upstream.PDFName.of('ColorSpace')).toString() === '/DeviceRGB')[1];
  const mask = main.dict.get(upstream.PDFName.of('SMask'));
  return {
    size: image.size(),
    rgb: Buffer.from(upstream.decodePDFRawStream(main).decode()),
    alpha: mask ? Buffer.from(upstream.decodePDFRawStream(parsed.context.lookup(mask)).decode()) : null,
  };
}

function expectedPng(options) {
  const { width = 9, height = 7, depth = 8, color = 6, palette, transparency } = options;
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color];
  const maximum = 2 ** depth - 1;
  const pixel = options.pixel ?? ((horizontal, vertical) => Array.from({ length: channels }, (_, channel) => (horizontal * 19 + vertical * 23 + channel * 31) % (maximum + 1)));
  const bytes = value => depth === 16 ? value >>> 8 : value * 255 / maximum;
  const rgb = [];
  const alpha = [];
  for (let vertical = 0; vertical < height; vertical++) {
    for (let horizontal = 0; horizontal < width; horizontal++) {
      const values = pixel(horizontal, vertical);
      let opacity = 255;
      if (color === 0 || color === 4) {
        rgb.push(...Array(3).fill(bytes(values[0])));
        if (color === 4) opacity = bytes(values[1]);
        else if (transparency && values[0] === Buffer.from(transparency).readUInt16BE()) opacity = 0;
      } else if (color === 3) {
        rgb.push(...palette.slice(values[0] * 3, values[0] * 3 + 3));
        opacity = transparency?.[values[0]] ?? 255;
      } else {
        rgb.push(...values.slice(0, 3).map(bytes));
        if (color === 6) opacity = bytes(values[3]);
        else if (transparency && values.every((value, index) => value === Buffer.from(transparency).readUInt16BE(index * 2))) opacity = 0;
      }
      alpha.push(opacity);
    }
  }
  return { size: { width, height }, rgb: Buffer.from(rgb), alpha: alpha.some(value => value < 255) ? Buffer.from(alpha) : null };
}

test('native PNG pixel and alpha planes match upstream for color types, depths and Adam7', async () => {
  const cases = [];
  for (const color of [0, 2, 4, 6]) {
    for (const depth of [8, 16]) for (const interlace of [false, true]) cases.push({ color, depth, interlace, split: true });
  }
  cases.push({ color: 0, depth: 1, interlace: true });
  for (const depth of [1, 2, 4, 8]) {
    for (const interlace of [false, true]) cases.push({
      color: 3, depth, interlace,
      palette: [255, 0, 0, 0, 255, 0], transparency: [0, 170],
      pixel: (horizontal, vertical) => [(horizontal + vertical) % 2],
    });
  }
  cases.push({ color: 0, depth: 8, transparency: [0, 0] });
  cases.push({ color: 2, depth: 8, transparency: [0, 0, 0, 31, 0, 62] });
  cases.push({ color: 6, width: 1, height: 1, interlace: true, pixel: () => [10, 20, 30, 255] });
  for (const options of cases) {
    const bytes = makePng(options);
    const actual = await decodedPng(native, bytes);
    assert.deepEqual(actual, expectedPng(options), JSON.stringify(options));
    const upstreamDropsTransparency = options.color === 0 && options.transparency?.every(value => value === 0);
    if (!(options.interlace && options.depth < 8) && !upstreamDropsTransparency) assert.deepEqual(actual, await decodedPng(upstream, bytes), JSON.stringify(options));
  }
});

test('packed Adam7 rows retain their logical pixels where upstream loses a filtered row', async () => {
  const options = { color: 0, depth: 1, interlace: true };
  const bytes = makePng(options);
  const expected = expectedPng(options);
  assert.deepEqual(await decodedPng(native, bytes), expected);
  const reference = await decodedPng(upstream, bytes);
  assert.notDeepEqual(reference.rgb, expected.rgb);
  assert.deepEqual(reference.rgb.subarray(5 * 27, 6 * 27), Buffer.alloc(27));
});

test('packed grayscale 2/4-bit samples retain full PNG intensity', async () => {
  for (const depth of [2, 4]) {
    const samples = depth === 2 ? [0, 1, 2, 3] : [0, 1, 8, 15];
    const bytes = makePng({ width: 4, height: 1, color: 0, depth, pixel: horizontal => [samples[horizontal]] });
    const decoded = await decodedPng(native, bytes);
    const expected = Buffer.from(samples.flatMap(value => Array(3).fill(value * 255 / (2 ** depth - 1))));
    assert.deepEqual(decoded.rgb, expected);
    assert.deepEqual((await decodedPng(upstream, bytes)).rgb, expected);
  }
});

test('grayscale transparent zero retains its alpha instead of upstream truthiness loss', async () => {
  const options = { color: 0, depth: 8, transparency: [0, 0] };
  const bytes = makePng(options);
  assert.deepEqual(await decodedPng(native, bytes), expectedPng(options));
  assert.equal((await decodedPng(upstream, bytes)).alpha, null);
});

test('JPEG RGB, gray, CMYK and progressive payloads retain original bytes and PDF color metadata', async () => {
  for (const name of ['rgb', 'gray', 'cmyk', 'progressive']) {
    const bytes = Uint8Array.from(Buffer.from(readFileSync(`test/fixtures/${name}.jpg.b64`, 'utf8'), 'base64'));
    const outputs = [];
    for (const implementation of [upstream, native]) {
      const document = await implementation.PDFDocument.create();
      const image = await document.embedJpg(bytes);
      assert.deepEqual(image.size(), { width: 13, height: 9 });
      assert.deepEqual(image.scale(2), { width: 26, height: 18 });
      assert.deepEqual(image.scaleToFit(130, 45), { width: 65, height: 45 });
      await image.embed();
      document.addPage().drawImage(image);
      const parsed = await upstream.PDFDocument.load(await document.save());
      const value = images(parsed)[0][1];
      assert.deepEqual(Buffer.from(value.getContents()), Buffer.from(bytes));
      outputs.push({ space: value.dict.get(upstream.PDFName.of('ColorSpace')).toString(), bits: value.dict.get(upstream.PDFName.of('BitsPerComponent')).asNumber(), decode: value.dict.get(upstream.PDFName.of('Decode'))?.toString() });
    }
    assert.deepEqual(outputs[1], outputs[0]);
  }
});

test('image inputs, ownership, shared resources, opacity and load/copy names remain valid', async () => {
  const bytes = makePng({ width: 2, height: 2, pixel: () => [255, 0, 0, 128] });
  const document = await native.PDFDocument.create();
  const padded = Buffer.concat([Buffer.from('junk'), bytes, Buffer.from('tail')]);
  const view = new Uint8Array(padded.buffer, padded.byteOffset + 4, bytes.length);
  const image = await document.embedPng(view);
  padded.fill(0);
  const page = document.addPage();
  page.drawImage(image, { x: 20, y: 30, width: 40, height: 30, opacity: 0.5, rotate: native.degrees(20), xSkew: native.degrees(10), ySkew: native.degrees(5) });
  page.drawImage(image);
  document.addPage().drawImage(image);
  const parsed = await upstream.PDFDocument.load(await document.save());
  assert.equal(images(parsed).length, 2);
  const refs = parsed.getPages().map(page => page.node.Resources().lookup(upstream.PDFName.of('XObject')).entries().map(([, ref]) => ref.toString()));
  assert.deepEqual(refs[0], refs[1]);
  const loaded = await native.PDFDocument.load(await document.save());
  const next = await loaded.embedPng(`data:image/png;base64,${bytes.toString('base64')}`);
  loaded.getPage(0).drawImage(next);
  const copy = await loaded.copy();
  const third = await copy.embedPng(Uint8Array.from(bytes).buffer);
  copy.getPage(0).drawImage(third);
  assert.equal((await upstream.PDFDocument.load(await copy.save())).getPageCount(), 2);
  assert.throws(() => loaded.getPage(0).drawImage(image), /another document/);
});

test('malformed PNG/JPEG and invalid drawing are rejected atomically', async () => {
  const document = await native.PDFDocument.create();
  const page = document.addPage();
  const bytes = makePng();
  const before = await document.save();
  for (let length = 0; length < bytes.length; length++) await assert.rejects(document.embedPng(bytes.subarray(0, length)));
  const checksum = Buffer.from(bytes);
  checksum[checksum.length - 1] ^= 1;
  await assert.rejects(document.embedPng(checksum));
  const animated = Buffer.concat([bytes.subarray(0, 33), chunk('acTL', Buffer.from([0, 0, 0, 2, 0, 0, 0, 0])), bytes.subarray(33)]);
  await assert.rejects(document.embedPng(animated), /AnimatedPngUnsupported/);
  for (const input of [Buffer.from('bad'), Buffer.from([255, 216, 255]), Buffer.from([255, 216, 255, 192, 255, 255])]) await assert.rejects(document.embedJpg(input));
  assert.deepEqual(await document.save(), before);
  const image = await document.embedPng(bytes);
  const withImage = await document.save();
  for (const options of [{ width: NaN }, { opacity: 2 }, { rotate: { type: 'degrees', angle: Infinity } }]) {
    assert.throws(() => page.drawImage(image, options));
    assert.deepEqual(await document.save(), withImage);
  }
});

test('image transform and transparency scene generates native and upstream render fixtures', async () => {
  mkdirSync('test-output', { recursive: true });
  const png = makePng({ width: 16, height: 16, interlace: true, pixel: (horizontal, vertical) => [horizontal * 16, vertical * 16, 120, (horizontal + vertical) * 8] });
  for (const [name, implementation] of [['native', native], ['upstream', upstream]]) {
    const document = await implementation.PDFDocument.create();
    const page = document.addPage([400, 500]);
    page.drawRectangle({ x: 0, y: 0, width: 400, height: 500, color: implementation.rgb(0.8, 0.9, 1) });
    const image = await document.embedPng(png);
    page.drawImage(image, { x: 40, y: 310, width: 120, height: 100, rotate: implementation.degrees(18), xSkew: implementation.degrees(8), ySkew: implementation.degrees(-5), opacity: 0.7, blendMode: implementation.BlendMode.Multiply });
    page.drawImage(image, { x: 220, y: 320, width: 120, height: 100 });
    for (const [index, fixture] of ['rgb', 'gray', 'cmyk', 'progressive'].entries()) {
      const bytes = Uint8Array.from(Buffer.from(readFileSync(`test/fixtures/${fixture}.jpg.b64`, 'utf8'), 'base64'));
      const jpeg = await document.embedJpg(bytes);
      page.drawImage(jpeg, { x: 40 + index % 2 * 180, y: 50 + Math.floor(index / 2) * 110, width: 130, height: 90 });
    }
    const output = await document.save();
    writeFileSync(`test-output/images-${name}.pdf`, output);
    assert.equal((await upstream.PDFDocument.load(output)).getPageCount(), 1);
  }
  for (const [name, options] of [
    ['adam-gray', { color: 0, depth: 1, interlace: true }],
    ['zero-gray', { color: 0, depth: 8, transparency: [0, 0] }],
  ]) {
    const bytes = makePng(options);
    writeFileSync(`test-output/${name}.png`, bytes);
    const decoded = await decodedPng(native, bytes);
    writeFileSync(`test-output/${name}.json`, JSON.stringify({ rgb: [...decoded.rgb], alpha: decoded.alpha && [...decoded.alpha] }));
  }
});
