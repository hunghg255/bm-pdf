'use strict';

const { Font, Encodings } = require('@pdf-lib/standard-fonts');
if (require('@pdf-lib/standard-fonts/package.json').version !== '1.0.0') throw new Error('Expected standard-fonts 1.0.0');

const requested = process.argv[2];
const encodingNames = ['WinAnsi', 'Symbol', 'ZapfDingbats'];
if (requested?.startsWith('encoding:')) {
  const encoding = Encodings[requested.slice(9)];
  if (!encoding) throw new Error('Unknown encoding');
  const output = Buffer.alloc(2 + encoding.supportedCodePoints.length * 5);
  output.writeUInt16LE(encoding.supportedCodePoints.length);
  encoding.supportedCodePoints.forEach((point, index) => {
    output.writeUInt32LE(point, 2 + index * 5);
    output[2 + index * 5 + 4] = encoding.encodeUnicodeCodePoint(point).code;
  });
  process.stdout.write(output.toString('base64'));
} else {
  const font = Font.load(requested);
  const encoding = Encodings[requested === 'Symbol' ? 'Symbol' : requested === 'ZapfDingbats' ? 'ZapfDingbats' : encodingNames[0]];
  const glyphs = new Map();
  for (const point of encoding.supportedCodePoints) {
    const glyph = encoding.encodeUnicodeCodePoint(point);
    glyphs.set(glyph.code, glyph.name);
  }
  const pairs = [];
  for (const [left, leftName] of glyphs) {
    for (const [right, rightName] of glyphs) {
      const amount = font.getXAxisKerningForPair(leftName, rightName) || 0;
      if (amount !== 0) pairs.push([(left << 8) | right, amount]);
    }
  }
  pairs.sort((left, right) => left[0] - right[0]);
  const output = Buffer.alloc(520 + pairs.length * 4);
  output.writeInt16LE(font.Ascender || font.FontBBox[3], 0);
  output.writeInt16LE(font.Descender || font.FontBBox[1], 2);
  output.writeInt16LE(font.Descender || 0, 4);
  for (let code = 0; code < 256; code++) output.writeUInt16LE(font.getWidthOfGlyph(glyphs.get(code)) || 250, 6 + code * 2);
  output.writeUInt16LE(pairs.length, 518);
  pairs.forEach(([key, amount], index) => {
    output.writeUInt16LE(key, 520 + index * 4);
    output.writeInt16LE(amount, 522 + index * 4);
  });
  process.stdout.write(output.toString('base64'));
}
