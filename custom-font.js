'use strict';

const binding = require('./binding');

const maxCachedLayouts = 4096;
// GPOS features only move glyphs, never change them: encoding needs glyph
// ids alone, so it shapes without them (much cheaper for kerned fonts).
const positioningFeatures = ['kern', 'mark', 'mkmk', 'curs', 'dist', 'abvm', 'blwm'];

function withoutPositioning(features) {
  const merged = Array.isArray(features) ? Object.fromEntries(features.map(tag => [tag, true])) : { ...features };
  for (const tag of positioningFeatures) merged[tag] = false;
  return merged;
}

class CustomFont {
  static async create(document, fontkit, bytes, options) {
    const data = Buffer.from(bytes);
    const font = await fontkit.create(data);
    return new CustomFont(document, font, data, options);
  }

  constructor(document, font, data, options) {
    this.document = document;
    this.font = font;
    this.data = data;
    this.features = options.features;
    this.substitutionFeatures = withoutPositioning(options.features);
    this.subset = options.subset ? font.createSubset() : undefined;
    this.glyphs = new Map();
    this.advanceCache = new Map();
    this.dirty = Boolean(this.subset);
    this.revision = 0;
    const family = font['OS/2']?.sFamilyClass ?? 0;
    const info = {
      name: options.customName || `${font.postscriptName || 'Font'}-bm${document._customFonts.length}`,
      unitsPerEm: font.unitsPerEm, ascent: font.ascent, descent: font.descent,
      capHeight: font.capHeight || font.ascent, xHeight: font.xHeight || 0,
      italicAngle: font.italicAngle, bbox: [font.bbox.minX, font.bbox.minY, font.bbox.maxX, font.bbox.maxY],
      flags: 4 | (font.post?.isFixedPitch ? 1 : 0) | (family >= 1 && family <= 7 ? 2 : 0) | (family === 10 ? 8 : 0) | (font.head?.macStyle?.italic ? 64 : 0),
      cff: Boolean(this.subset ? this.subset.cff : font.cff),
    };
    if (!this.subset) {
      for (const point of font.characterSet) {
        const glyph = font.glyphForCodePoint(point);
        if (!this.glyphs.has(glyph.id)) this.glyphs.set(glyph.id, glyph);
      }
    }
    this.id = document._native.embedCustomFont(data, info, this.metadata());
  }

  metadata() {
    return [...this.glyphs].sort(([first], [second]) => first - second).map(([id, glyph]) => ({ id, width: glyph.advanceWidth, codePoints: [...glyph.codePoints] }));
  }

  encode(text) {
    const { glyphs } = this.font.layout(text, this.substitutionFeatures);
    const encoded = glyphs.map(glyph => {
      if (!this.subset) return glyph.id;
      const id = this.subset.includeGlyph(glyph);
      this.glyphs.set(id, glyph);
      return id;
    });
    this.revision++;
    this.dirty = true;
    return encoded;
  }

  // Shaping depends only on the text (the font and features are fixed), so
  // per-word results are cached: fontkit's per-call setup dominates the
  // cost of laying out short strings, and words repeat.
  advances(text) {
    let advances = this.advanceCache.get(text);
    if (advances === undefined) {
      if (this.advanceCache.size >= maxCachedLayouts) this.advanceCache.clear();
      advances = this.font.layout(text, this.features).glyphs.map(glyph => glyph.advanceWidth);
      this.advanceCache.set(text, advances);
    }
    return advances;
  }

  width(text, size) {
    return this.document._native.customFontWidth(this.id, this.advances(text), size);
  }

  lines(text, size, maximum, breaks) {
    const cleaned = binding.cleanFontText(text);
    if (maximum === undefined) return cleaned.split(/[\n\r\f]/);
    if (typeof maximum !== 'number' || !Number.isFinite(maximum)) throw new TypeError('Expected finite maxWidth');
    if (!Array.isArray(breaks) || breaks.some(rule => typeof rule !== 'string' || /^[\n\r\v\f]$/.test(rule))) throw new TypeError('Invalid word breaks');
    const lines = [];
    let line = '';
    let width = 0;
    let position = 0;
    const flush = () => { if (line) lines.push(line); line = ''; width = 0; };
    while (position < cleaned.length) {
      if (/[\n\r\f]/.test(cleaned[position])) { flush(); position++; continue; }
      const start = position;
      while (position < cleaned.length && !/[\n\r]/.test(cleaned[position])) {
        const rule = breaks.find(candidate => cleaned.startsWith(candidate, position));
        if (rule !== undefined) { position += rule.length || (cleaned.codePointAt(position) > 0xffff ? 2 : 1); break; }
        position += cleaned.codePointAt(position) > 0xffff ? 2 : 1;
      }
      const word = cleaned.slice(start, position);
      const measured = this.width(word, size);
      if (width + measured > maximum) flush();
      line += word;
      width += measured;
    }
    flush();
    return lines;
  }

  async embed() {
    while (this.dirty || this.pending) {
      if (!this.pending) this.pending = this.writeSnapshot().finally(() => { this.pending = undefined; });
      await this.pending;
    }
  }

  async writeSnapshot() {
    const revision = this.revision;
    if (!this.subset) {
      for (const point of this.font.characterSet) {
        const glyph = this.font.glyphForCodePoint(point);
        this.glyphs.set(glyph.id, glyph);
      }
      this.document._native.updateCustomFont(this.id, this.data, this.metadata());
      this.dirty = this.revision !== revision;
      return;
    }
    const glyphs = this.metadata();
    const parts = [];
    await new Promise((resolve, reject) => {
      const stream = this.subset.encodeStream();
      stream.on('data', bytes => parts.push(Buffer.from(bytes)));
      stream.on('end', resolve);
      stream.on('error', reject);
    });
    this.document._native.updateCustomFont(this.id, Buffer.concat(parts), glyphs);
    this.dirty = this.revision !== revision;
  }
}

module.exports = { CustomFont };
