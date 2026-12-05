'use strict';

const { Readable } = require('node:stream');
const records = require('./fixtures/custom-fonts.json');

function provider(kind) {
  const record = records[kind];
  const glyphs = record.glyphs.map(glyph => ({ ...glyph, codePoints: [...glyph.codePoints] }));
  const font = {
    ...record.info,
    characterSet: Object.keys(record.cmap).map(Number),
    glyphForCodePoint(point) { return glyphs[record.cmap[point] ?? 0]; },
    layout(text, features) {
      const key = text + (features?.liga === false ? '|liga=false' : '');
      const ids = record.shapes[key] ?? [...text].map(character => record.cmap[character.codePointAt(0)] ?? 0);
      return { glyphs: ids.map(id => glyphs[id]) };
    },
    createSubset() {
      const included = [];
      return {
        cff: kind === 'cff',
        includeGlyph(glyph) {
          if (!included.includes(glyph.id)) included.push(glyph.id);
          return included.indexOf(glyph.id) + 1;
        },
        encodeStream() {
          const encoded = record.programs[included.join(',')];
          if (!encoded) throw new Error(`No fixture subset for ${included.join(',')}`);
          return Readable.from([Buffer.from(encoded, 'base64')]);
        },
      };
    },
  };
  return { record, font, kit: { create() { return font; } }, data: Uint8Array.from(Buffer.from(record.data, 'base64')) };
}

module.exports = { provider };
