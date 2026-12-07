'use strict';

const binding = require('../native/binding');

const maxCachedLayouts = 4096;
// GPOS features only move glyphs, never change them: encoding needs glyph
// ids alone, so it shapes without them (much cheaper for kerned fonts).
const positioningFeatures = ['kern', 'mark', 'mkmk', 'curs', 'dist', 'abvm', 'blwm'];

function withoutPositioning(features) {
  const merged = Array.isArray(features) ? Object.fromEntries(features.map(tag => [tag, true])) : { ...features };
  for (const tag of positioningFeatures) merged[tag] = false;
  return merged;
}

// Parsed fonts and their shaping results are shared by every document that
// embeds the same font bytes (same content hash) through the same fontkit:
// parsing and shaping are deterministic, and both dominate embedding cost.
// Per-document state (the subset and its glyph ids) is never shared.
const maxSharedFonts = 8;
const sharedFonts = new WeakMap(); // fontkit -> Map(content hash -> Shared)

class Shared {
  constructor(font) {
    this.font = font;
    this.shapes = new Map(); // features key -> Map(text -> glyphs)
    this.subsets = new Map(); // glyph id list -> encoded subset bytes
  }
  shapesFor(features) {
    const key = JSON.stringify(features ?? null);
    let cache = this.shapes.get(key);
    if (cache === undefined) this.shapes.set(key, cache = { glyphs: new Map(), units: new Map(), lines: new Map() });
    return cache;
  }
}

async function sharedFont(fontkit, data) {
  let fonts = sharedFonts.get(fontkit);
  if (fonts === undefined) sharedFonts.set(fontkit, fonts = new Map());
  const key = binding.contentHash(data);
  let shared = fonts.get(key);
  if (shared === undefined) {
    shared = new Shared(await fontkit.create(data));
    if (fonts.size >= maxSharedFonts) fonts.delete(fonts.keys().next().value);
    fonts.set(key, shared);
  }
  return shared;
}

class CustomFont {
  static async create(document, fontkit, bytes, options) {
    const data = Buffer.from(bytes);
    const shared = await sharedFont(fontkit, data);
    return new CustomFont(document, shared, data, options);
  }

  constructor(document, shared, data, options) {
    const font = shared.font;
    this.document = document;
    this.shared = shared;
    this.font = font;
    this.data = data;
    this.features = options.features;
    this.substitutionFeatures = withoutPositioning(options.features);
    this.shapes = shared.shapesFor(this.substitutionFeatures);
    this.subset = options.subset ? font.createSubset() : undefined;
    this.glyphs = new Map();
    this.encodeCache = new Map();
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

  // Encoded lines are cached by text like advances: a repeated line maps to
  // the same glyphs, already in the subset.
  encode(text) {
    const cached = this.encodeCache.get(text);
    if (cached !== undefined) return cached;
    const encoded = this.shape(text).map(glyph => {
      if (!this.subset) return glyph.id;
      const id = this.subset.includeGlyph(glyph);
      this.glyphs.set(id, glyph);
      return id;
    });
    this.revision++;
    this.dirty = true;
    if (this.encodeCache.size >= maxCachedLayouts) this.encodeCache.clear();
    this.encodeCache.set(text, encoded);
    return encoded;
  }

  // Shaping depends only on the text (the font and features are fixed), so
  // per-word results are cached: fontkit's per-call setup dominates the
  // cost of laying out short strings, and words repeat.
  // Glyphs of `text` after substitution (positioning never changes them).
  shape(text) {
    const cache = this.shapes.glyphs;
    let glyphs = cache.get(text);
    if (glyphs === undefined) {
      if (cache.size >= maxCachedLayouts) cache.clear();
      glyphs = this.font.layout(text, this.substitutionFeatures).glyphs;
      cache.set(text, glyphs);
    }
    return glyphs;
  }

  // Advance widths come from the glyphs alone: positioning features change
  // offsets, not advanceWidth.
  advances(text) {
    return this.shape(text).map(glyph => glyph.advanceWidth);
  }

  // Same arithmetic as the native width (custom_fonts.zig), without a
  // native call per word; unusual input still goes native for its errors.
  width(text, size) {
    const cache = this.shapes.units;
    let units = cache.get(text);
    if (units === undefined) {
      const scale = 1000 / this.font.unitsPerEm;
      units = 0;
      for (const glyph of this.shape(text)) units += glyph.advanceWidth * scale;
      if (cache.size >= maxCachedLayouts) cache.clear();
      cache.set(text, units);
    }
    const result = units * (size / 1000);
    if (Number.isFinite(result) && Number.isFinite(size)) return result;
    return this.document._native.customFontWidth(this.id, this.advances(text), size);
  }

  lines(text, size, maximum, breaks) {
    const cleaned = binding.cleanFontText(text);
    if (maximum === undefined) return cleaned.split(/[\n\r\f]/);
    if (typeof maximum !== 'number' || !Number.isFinite(maximum)) throw new TypeError('Expected finite maxWidth');
    if (!Array.isArray(breaks) || breaks.some(rule => typeof rule !== 'string' || /^[\n\r\v\f]$/.test(rule))) throw new TypeError('Invalid word breaks');
    // Wrapping depends only on these inputs; repeated paragraphs reuse it.
    const key = `${size}\u0000${maximum}\u0000${breaks.join('\u0001')}\u0000${cleaned}`;
    const cache = this.shapes.lines;
    const cached = cache.get(key);
    if (cached !== undefined) return cached.slice();
    const result = breaks.every(rule => rule.length === 1 && rule.charCodeAt(0) < 0xd800) ? this.wrapSingle(cleaned, size, maximum, new Set(breaks)) : this.wrap(cleaned, size, maximum, breaks);
    if (cache.size >= 256) cache.clear();
    cache.set(key, result);
    return result.slice();
  }

  // `wrap` for break rules that are single UTF-16 units (the usual [' ']).
  wrapSingle(cleaned, size, maximum, breaks) {
    const lines = [];
    let line = '';
    let width = 0;
    let position = 0;
    const length = cleaned.length;
    while (position < length) {
      const code = cleaned.charCodeAt(position);
      if (code === 10 || code === 13 || code === 12) {
        if (line) lines.push(line);
        line = ''; width = 0; position++;
        continue;
      }
      const start = position;
      while (position < length) {
        const current = cleaned.charCodeAt(position);
        if (current === 10 || current === 13) break;
        position++;
        if (breaks.has(cleaned[position - 1])) break;
      }
      const word = cleaned.slice(start, position);
      const measured = this.width(word, size);
      if (width + measured > maximum) { if (line) lines.push(line); line = ''; width = 0; }
      line += word;
      width += measured;
    }
    if (line) lines.push(line);
    return lines;
  }

  wrap(cleaned, size, maximum, breaks) {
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
    // The subset's bytes depend only on its glyphs, in inclusion order.
    const key = Array.isArray(this.subset.glyphs) ? this.subset.glyphs.join(',') : undefined;
    let bytes = key === undefined ? undefined : this.shared.subsets.get(key);
    if (bytes === undefined) {
      const parts = [];
      await new Promise((resolve, reject) => {
        const stream = this.subset.encodeStream();
        stream.on('data', part => parts.push(Buffer.from(part)));
        stream.on('end', resolve);
        stream.on('error', reject);
      });
      bytes = Buffer.concat(parts);
      if (key !== undefined) {
        if (this.shared.subsets.size >= 64) this.shared.subsets.clear();
        this.shared.subsets.set(key, bytes);
      }
    }
    this.document._native.updateCustomFont(this.id, bytes, glyphs);
    this.dirty = this.revision !== revision;
  }
}

module.exports = { CustomFont };
