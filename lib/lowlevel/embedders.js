'use strict';
// pdf-lib's embedders: objects that write a font, image, page, file or
// script into any PDFContext (PDFDocument's own embed* methods use the
// native engine instead). Standard font metrics and PNG decoding come from
// the native engine.

const binding = require('../native/binding');
const { PDFName, PDFNumber, PDFString, PDFHexString } = require('../core/primitives.js');
const { PDFArray } = require('../core/collections.js');
const { PDFStream, PDFRawStream, PDFContentStream } = require('../core/streams.js');
const { decodePDFRawStream } = require('../core/decode/decode.js');
const { Cache } = require('../core/cache.js');
const { MissingPageContentsEmbeddingError, UnrecognizedStreamTypeError } = require('../core/errors.js');
const {
  toHexString, toHexStringOfMinLength, byAscendingId, sortedUniq, mergeUint8Arrays, mergeIntoTypedArray,
  isWithinBMP, hasSurrogates, highSurrogate, lowSurrogate,
} = require('./utils.js');

// Registers `object`, or assigns it to `ref` when one is given.
function place(context, object, ref) {
  if (!ref) return context.register(object);
  context.assign(ref, object);
  return ref;
}

// ------------------------------------------------------------ standard fonts

const standardFontNames = ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique', 'Helvetica', 'Helvetica-Bold',
  'Helvetica-Oblique', 'Helvetica-BoldOblique', 'Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic', 'Symbol', 'ZapfDingbats'];

// One of the 14 standard Type 1 fonts. Text is encoded with WinAnsi (Symbol
// and ZapfDingbats with their built-in encodings); metrics include kerning.
class StandardFontEmbedder {
  static for(fontName, customName) { return new StandardFontEmbedder(fontName, customName); }

  constructor(fontName, customName) {
    const id = standardFontNames.indexOf(fontName);
    if (id < 0) throw new Error(`Unknown standard font: ${fontName}`);
    this.id = id;
    this.fontName = fontName;
    this.customName = customName;
    const encodingName = fontName === 'ZapfDingbats' ? 'ZapfDingbats' : fontName === 'Symbol' ? 'Symbol' : 'WinAnsi';
    this.encoding = { name: encodingName };
    this.font = { FontName: fontName };
  }

  encodeText(text) { return PDFHexString.of(binding.encodeFontText(this.id, text)); }
  widthOfTextAtSize(text, size) { return binding.fontWidth(this.id, text, size); }
  heightOfFontAtSize(size, options = {}) { return binding.fontHeight(this.id, size, options.descender ?? true); }
  sizeOfFontAtHeight(height) { return binding.fontSizeAtHeight(this.id, height); }

  embedIntoContext(context, ref) {
    const fontDict = context.obj({
      Type: 'Font',
      Subtype: 'Type1',
      BaseFont: this.customName || this.fontName,
      Encoding: this.encoding.name === 'WinAnsi' ? 'WinAnsiEncoding' : undefined,
    });
    return place(context, fontDict, ref);
  }
}

// ------------------------------------------------------------ custom fonts

const cmapHex = value => toHexStringOfMinLength(value, 4);

function cmapCodePoint(codePoint) {
  if (isWithinBMP(codePoint)) return cmapHex(codePoint);
  if (hasSurrogates(codePoint)) return `${cmapHex(highSurrogate(codePoint))}${cmapHex(lowSurrogate(codePoint))}`;
  throw new Error(`0x${toHexString(codePoint)} is not a valid UTF-8 or UTF-16 codepoint.`);
}

// A ToUnicode CMap mapping each glyph's id (as given by `glyphId`) to its
// code points.
function createCmap(glyphs, glyphId) {
  const lines = glyphs.map(glyph => `<${cmapHex(glyphId(glyph))}> <${glyph.codePoints.map(cmapCodePoint).join('')}>`);
  return [
    '/CIDInit /ProcSet findresource begin', '12 dict begin', 'begincmap', '/CIDSystemInfo <<', '  /Registry (Adobe)',
    '  /Ordering (UCS)', '  /Supplement 0', '>> def', '/CMapName /Adobe-Identity-UCS def', '/CMapType 2 def',
    '1 begincodespacerange', '<0000><ffff>', 'endcodespacerange', `${lines.length} beginbfchar`, ...lines, 'endbfchar', 'endcmap',
    'CMapName currentdict /CMap defineresource pop', 'end', 'end',
  ].join('\n');
}

// FontDescriptor /Flags: fixed pitch, serif, symbolic, script and italic.
function deriveFontFlags(font) {
  const familyClass = font['OS/2'] ? font['OS/2'].sFamilyClass : 0;
  let flags = 1 << 2; // symbolic: the font may use non-Latin characters
  if (font.post.isFixedPitch) flags |= 1 << 0;
  if (familyClass >= 1 && familyClass <= 7) flags |= 1 << 1;
  if (familyClass === 10) flags |= 1 << 3;
  if (font.head.macStyle.italic) flags |= 1 << 6;
  return flags;
}

// A TrueType or OpenType font parsed by fontkit, embedded whole as a Type 0
// font with Identity-H encoding (glyph ids as character codes).
class CustomFontEmbedder {
  static async for(fontkit, fontData, customName, fontFeatures) {
    const font = await fontkit.create(fontData);
    return new CustomFontEmbedder(font, fontData, customName, fontFeatures);
  }

  constructor(font, fontData, customName, fontFeatures) {
    this.font = font;
    this.scale = 1000 / font.unitsPerEm;
    this.fontData = fontData;
    this.fontName = font.postscriptName || 'Font';
    this.customName = customName;
    this.fontFeatures = fontFeatures;
    this.baseFontName = '';
    this.glyphCache = Cache.populatedBy(() => this.allGlyphsInFontSortedById());
  }

  encodeText(text) {
    const { glyphs } = this.font.layout(text, this.fontFeatures);
    return PDFHexString.of(glyphs.map(glyph => toHexStringOfMinLength(glyph.id, 4)).join(''));
  }

  widthOfTextAtSize(text, size) {
    const { glyphs } = this.font.layout(text, this.fontFeatures);
    let width = 0;
    for (const glyph of glyphs) width += glyph.advanceWidth * this.scale;
    return width * (size / 1000);
  }

  verticalExtent() {
    const { ascent, descent, bbox } = this.font;
    return { top: (ascent || bbox.maxY) * this.scale, bottom: (descent || bbox.minY) * this.scale };
  }

  heightOfFontAtSize(size, options = {}) {
    const { top, bottom } = this.verticalExtent();
    let height = top - bottom;
    if (!(options.descender ?? true)) height -= Math.abs(this.font.descent) || 0;
    return (height / 1000) * size;
  }

  sizeOfFontAtHeight(height) {
    const { top, bottom } = this.verticalExtent();
    return (1000 * height) / (top - bottom);
  }

  embedIntoContext(context, ref) {
    this.baseFontName = this.customName || context.addRandomSuffix(this.fontName);
    return this.embedFontDict(context, ref);
  }

  async embedFontDict(context, ref) {
    const descendant = await this.embedCIDFontDict(context);
    const toUnicode = this.embedUnicodeCmap(context);
    const fontDict = context.obj({
      Type: 'Font',
      Subtype: 'Type0',
      BaseFont: this.baseFontName,
      Encoding: 'Identity-H',
      DescendantFonts: [descendant],
      ToUnicode: toUnicode,
    });
    return place(context, fontDict, ref);
  }

  isCFF() { return this.font.cff; }

  async embedCIDFontDict(context) {
    const descriptor = await this.embedFontDescriptor(context);
    return context.register(context.obj({
      Type: 'Font',
      Subtype: this.isCFF() ? 'CIDFontType0' : 'CIDFontType2',
      CIDToGIDMap: 'Identity',
      BaseFont: this.baseFontName,
      CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
      FontDescriptor: descriptor,
      W: this.computeWidths(),
    }));
  }

  async embedFontDescriptor(context) {
    const fontFile = await this.embedFontStream(context);
    const { scale } = this;
    const { italicAngle, ascent, descent, capHeight, xHeight } = this.font;
    const { minX, minY, maxX, maxY } = this.font.bbox;
    return context.register(context.obj({
      Type: 'FontDescriptor',
      FontName: this.baseFontName,
      Flags: deriveFontFlags(this.font),
      FontBBox: [minX * scale, minY * scale, maxX * scale, maxY * scale],
      ItalicAngle: italicAngle,
      Ascent: ascent * scale,
      Descent: descent * scale,
      CapHeight: (capHeight || ascent) * scale,
      XHeight: (xHeight || 0) * scale,
      StemV: 0,
      [this.isCFF() ? 'FontFile3' : 'FontFile2']: fontFile,
    }));
  }

  async serializeFont() { return this.fontData; }

  async embedFontStream(context) {
    const stream = context.flateStream(await this.serializeFont(), { Subtype: this.isCFF() ? 'CIDFontType0C' : undefined });
    return context.register(stream);
  }

  embedUnicodeCmap(context) {
    return context.register(context.flateStream(createCmap(this.glyphCache.access(), glyph => this.glyphId(glyph))));
  }

  glyphId(glyph) { return glyph ? glyph.id : -1; }

  // The /W array: runs of consecutive glyph ids, each with its widths.
  computeWidths() {
    const glyphs = this.glyphCache.access();
    const widths = [];
    let run = [];
    glyphs.forEach((glyph, index) => {
      const id = this.glyphId(glyph);
      if (index === 0) {
        widths.push(id);
      } else if (id - this.glyphId(glyphs[index - 1]) !== 1) {
        widths.push(run, id);
        run = [];
      }
      run.push(glyph.advanceWidth * this.scale);
    });
    widths.push(run);
    return widths;
  }

  allGlyphsInFontSortedById() {
    const glyphs = this.font.characterSet.map(codePoint => this.font.glyphForCodePoint(codePoint));
    return sortedUniq(glyphs.sort(byAscendingId), glyph => glyph.id);
  }
}

// Like CustomFontEmbedder, but embeds only the glyphs of the text encoded
// so far, renumbered from 1.
class CustomFontSubsetEmbedder extends CustomFontEmbedder {
  static async for(fontkit, fontData, customFontName, fontFeatures) {
    const font = await fontkit.create(fontData);
    return new CustomFontSubsetEmbedder(font, fontData, customFontName, fontFeatures);
  }

  constructor(font, fontData, customFontName, fontFeatures) {
    super(font, fontData, customFontName, fontFeatures);
    this.subset = this.font.createSubset();
    this.glyphs = [];
    this.glyphCache = Cache.populatedBy(() => this.glyphs);
    this.glyphIdMap = new Map();
  }

  encodeText(text) {
    const { glyphs } = this.font.layout(text, this.fontFeatures);
    const codes = glyphs.map(glyph => {
      const subsetId = this.subset.includeGlyph(glyph);
      this.glyphs[subsetId - 1] = glyph;
      this.glyphIdMap.set(glyph.id, subsetId);
      return toHexStringOfMinLength(subsetId, 4);
    });
    this.glyphCache.invalidate();
    return PDFHexString.of(codes.join(''));
  }

  isCFF() { return this.subset.cff; }
  glyphId(glyph) { return glyph ? this.glyphIdMap.get(glyph.id) : -1; }

  serializeFont() {
    return new Promise((resolve, reject) => {
      const parts = [];
      this.subset.encodeStream()
        .on('data', bytes => parts.push(bytes))
        .on('end', () => resolve(mergeUint8Arrays(parts)))
        .on('error', reject);
    });
  }
}

// ------------------------------------------------------------ images

const jpegColorSpaces = { 1: 'DeviceGray', 3: 'DeviceRGB', 4: 'DeviceCMYK' };

// A JPEG embedded as-is (DCTDecode); its size and color space come from the
// first start-of-frame marker.
class JpegEmbedder {
  static async for(imageData) {
    const view = new DataView(imageData.buffer, imageData.byteOffset, imageData.byteLength);
    if (view.getUint16(0) !== 0xffd8) throw new Error('SOI not found in JPEG');
    let position = 2;
    let marker;
    const isFrame = value => value >= 0xffc0 && value <= 0xffcf && value !== 0xffc4;
    while (position < view.byteLength) {
      marker = view.getUint16(position);
      position += 2;
      if (isFrame(marker)) break;
      position += view.getUint16(position);
    }
    if (!isFrame(marker)) throw new Error('Invalid JPEG');
    position += 2;
    const bitsPerComponent = view.getUint8(position);
    const height = view.getUint16(position + 1);
    const width = view.getUint16(position + 3);
    const colorSpace = jpegColorSpaces[view.getUint8(position + 5)];
    if (!colorSpace) throw new Error('Unknown JPEG channel.');
    return new JpegEmbedder(imageData, bitsPerComponent, width, height, colorSpace);
  }

  constructor(imageData, bitsPerComponent, width, height, colorSpace) {
    this.imageData = imageData;
    this.bitsPerComponent = bitsPerComponent;
    this.width = width;
    this.height = height;
    this.colorSpace = colorSpace;
  }

  async embedIntoContext(context, ref) {
    const xObject = context.stream(this.imageData, {
      Type: 'XObject',
      Subtype: 'Image',
      BitsPerComponent: this.bitsPerComponent,
      Width: this.width,
      Height: this.height,
      ColorSpace: this.colorSpace,
      Filter: 'DCTDecode',
      // Adobe CMYK JPEGs store inverted components.
      Decode: this.colorSpace === 'DeviceCMYK' ? [1, 0, 1, 0, 1, 0, 1, 0] : undefined,
    });
    return place(context, xObject, ref);
  }
}

const PngType = Object.freeze({
  Greyscale: 'Greyscale', Truecolour: 'Truecolour', IndexedColour: 'IndexedColour',
  GreyscaleWithAlpha: 'GreyscaleWithAlpha', TruecolourWithAlpha: 'TruecolourWithAlpha',
});
const pngTypes = { 0: PngType.Greyscale, 2: PngType.Truecolour, 3: PngType.IndexedColour, 4: PngType.GreyscaleWithAlpha, 6: PngType.TruecolourWithAlpha };

// A decoded PNG: 8-bit RGB samples, and alpha samples when any pixel is not
// fully opaque. Decoded by the native engine.
class PNG {
  static load(pngData) { return new PNG(pngData); }

  constructor(pngData) {
    const decoded = binding.decodePngImage(pngData);
    this.rgbChannel = new Uint8Array(decoded.rgb);
    const alpha = new Uint8Array(decoded.alpha);
    if (alpha.some(value => value < 255)) this.alphaChannel = alpha;
    this.type = pngTypes[decoded.color];
    this.width = decoded.width;
    this.height = decoded.height;
    this.bitsPerComponent = 8;
  }
}

class PngEmbedder {
  static async for(imageData) { return new PngEmbedder(PNG.load(imageData)); }

  constructor(png) {
    this.image = png;
    this.bitsPerComponent = png.bitsPerComponent;
    this.width = png.width;
    this.height = png.height;
    this.colorSpace = 'DeviceRGB';
  }

  async embedIntoContext(context, ref) {
    const SMask = this.embedAlphaChannel(context);
    const xObject = context.flateStream(this.image.rgbChannel, {
      Type: 'XObject',
      Subtype: 'Image',
      BitsPerComponent: this.image.bitsPerComponent,
      Width: this.image.width,
      Height: this.image.height,
      ColorSpace: this.colorSpace,
      SMask,
    });
    return place(context, xObject, ref);
  }

  embedAlphaChannel(context) {
    if (!this.image.alphaChannel) return undefined;
    return context.register(context.flateStream(this.image.alphaChannel, {
      Type: 'XObject',
      Subtype: 'Image',
      Height: this.image.height,
      Width: this.image.width,
      BitsPerComponent: this.image.bitsPerComponent,
      ColorSpace: 'DeviceGray',
      Decode: [0, 1],
    }));
  }
}

// ------------------------------------------------------------ pages

// A page's contents and resources as a form XObject. The bounding box
// defaults to the page's media box, moved to the origin.
class PDFPageEmbedder {
  static async for(page, boundingBox, transformationMatrix) { return new PDFPageEmbedder(page, boundingBox, transformationMatrix); }

  constructor(page, boundingBox, transformationMatrix) {
    this.page = page;
    const box = boundingBox ?? PDFPageEmbedder.fullPageBoundingBox(page);
    this.width = box.right - box.left;
    this.height = box.top - box.bottom;
    this.boundingBox = box;
    this.transformationMatrix = transformationMatrix ?? [1, 0, 0, 1, -box.left, -box.bottom];
  }

  static fullPageBoundingBox(page) {
    const mediaBox = page.MediaBox();
    const at = index => mediaBox.lookup(index, PDFNumber).asNumber();
    return { left: 0, bottom: 0, right: at(2) - at(0), top: at(3) - at(1) };
  }

  async embedIntoContext(context, ref) {
    const { Contents, Resources } = this.page.normalizedEntries();
    if (!Contents) throw new MissingPageContentsEmbeddingError();
    const { left, bottom, right, top } = this.boundingBox;
    const xObject = context.flateStream(this.decodeContents(Contents), {
      Type: 'XObject',
      Subtype: 'Form',
      FormType: 1,
      BBox: [left, bottom, right, top],
      Matrix: this.transformationMatrix,
      Resources,
    });
    return place(context, xObject, ref);
  }

  // The decoded content streams, each followed by a newline.
  decodeContents(contents) {
    const parts = [];
    for (let index = 0; index < contents.size(); index++) {
      const stream = contents.lookup(index, PDFStream);
      if (stream instanceof PDFRawStream) parts.push(decodePDFRawStream(stream).decode());
      else if (stream instanceof PDFContentStream) parts.push(stream.getUnencodedContents());
      else throw new UnrecognizedStreamTypeError(stream);
      parts.push(Uint8Array.of(10));
    }
    return mergeIntoTypedArray(...parts);
  }
}

// ------------------------------------------------------------ files, scripts

// An embedded file stream and its file specification dictionary.
class FileEmbedder {
  static for(bytes, fileName, options = {}) { return new FileEmbedder(bytes, fileName, options); }

  constructor(fileData, fileName, options = {}) {
    this.fileData = fileData;
    this.fileName = fileName;
    this.options = options;
  }

  async embedIntoContext(context, ref) {
    const { mimeType, description, creationDate, modificationDate, afRelationship } = this.options;
    const stream = context.flateStream(this.fileData, {
      Type: 'EmbeddedFile',
      Subtype: mimeType ?? undefined,
      Params: {
        Size: this.fileData.length,
        CreationDate: creationDate ? PDFString.fromDate(creationDate) : undefined,
        ModDate: modificationDate ? PDFString.fromDate(modificationDate) : undefined,
      },
    });
    const streamRef = context.register(stream);
    const fileSpec = context.obj({
      Type: 'Filespec',
      F: PDFString.of(this.fileName),
      UF: PDFHexString.fromText(this.fileName),
      EF: { F: streamRef },
      Desc: description ? PDFHexString.fromText(description) : undefined,
      AFRelationship: afRelationship ?? undefined,
    });
    return place(context, fileSpec, ref);
  }
}

// A JavaScript action dictionary.
class JavaScriptEmbedder {
  static for(script, scriptName) { return new JavaScriptEmbedder(script, scriptName); }

  constructor(script, scriptName) {
    this.script = script;
    this.scriptName = scriptName;
  }

  async embedIntoContext(context, ref) {
    return place(context, context.obj({ Type: 'Action', S: 'JavaScript', JS: PDFHexString.fromText(this.script) }), ref);
  }
}

// A document-level script: embed() adds it to the catalog's
// /Names /JavaScript name tree.
class PDFJavaScript {
  static of(ref, doc, embedder) { return new PDFJavaScript(ref, doc, embedder); }

  constructor(ref, doc, embedder) {
    this.ref = ref;
    this.doc = doc;
    this.embedder = embedder;
    this.alreadyEmbedded = false;
  }

  async embed() {
    if (this.alreadyEmbedded) return;
    const { catalog, context } = this.doc;
    const ref = await this.embedder.embedIntoContext(context, this.ref);
    const child = (dict, key, create) => {
      if (!dict.has(PDFName.of(key))) dict.set(PDFName.of(key), context.obj(create));
      return dict.lookup(PDFName.of(key));
    };
    const scripts = child(child(child(catalog, 'Names', {}), 'JavaScript', {}), 'Names', []);
    if (!(scripts instanceof PDFArray)) throw new TypeError('Expected the /Names array of the JavaScript name tree');
    scripts.push(PDFHexString.fromText(this.embedder.scriptName));
    scripts.push(ref);
    this.alreadyEmbedded = true;
  }
}

module.exports = {
  StandardFontEmbedder, CustomFontEmbedder, CustomFontSubsetEmbedder, createCmap, deriveFontFlags,
  JpegEmbedder, PngEmbedder, PNG, PngType, PDFPageEmbedder, FileEmbedder, JavaScriptEmbedder, PDFJavaScript,
};
