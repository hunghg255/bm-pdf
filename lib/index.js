'use strict';

const binding = require('./native/binding');
const { NativeDocument } = binding;
const operators = require('./core/primitives');
const collections = require('./core/collections');
const streamObjects = require('./core/streams');
const documentStructures = require('./core/structures');
const writerStreams = require('./writer/streams');
const writers = require('./writer/writers');
const nativeState = require('./native/state');
const errors = require('./core/errors');
const enums = require('./core/enums');
const cacheObjects = require('./core/cache');
const contextObjects = require('./core/context');
const streamDecoders = require('./core/decode/decode');
const forms = require('./api/forms');
const viewerPreferences = require('./api/viewer-preferences');
const textUtils = require('./text/utils');
const { layoutSinglelineText, layoutMultilineText, layoutCombedText, CombedTextLayoutError } = require('./text/layout');
const { CustomFont } = require('./api/custom-font');
const customFontStates = new WeakMap();
const standardFontIds = new WeakMap();
// Native methods that only read document state. Every other call may change
// it and advances the document's version, which invalidates JS-side caches
// (form field listings). Unknown methods count as mutating, so a missing
// entry costs speed, never correctness.
const readOnlyNativeMethods = new Set(['getPageIds', 'getPageCount', 'getSize', 'getBox', 'getRotation', 'getMetadata', 'hasViewerPreferences', 'getViewerPreference', 'contextObjectLimit', 'contextHeaderVersion', 'contextObjectState', 'contextObjectIsStream', 'readContextScalar', 'readContextObject', 'findAnnotationPage', 'customFontWidth', 'customFontHeight', 'customFontSizeAtHeight', 'validateTextOptions', 'formFields', 'formFieldsJson', 'formFieldInfo', 'newTextWidgetInfo', 'formNeedsAppearance', 'formHasXFA', 'buttonCaptions', 'textWidgetInfos', 'isEncrypted', 'graphObject', 'graphObjectPacked', 'readContextObjectPacked', 'contextStreamMatches', 'readLentObjectPacked', 'readLentObjectScratch', 'contextCopyLent', 'graphReferences', 'graphRoot', 'graphTrailer', 'hasPendingEmbeds']);
const nativeVersions = nativeState.versions;
// The wrapped methods live on one prototype between each NativeDocument
// and its class prototype (built once), so tracking a document is cheap.
const trackedState = Symbol('bm-pdf native state');
const rawNativeMethods = {};
const trackedPrototype = Object.create(NativeDocument.prototype);
for (const name of Object.getOwnPropertyNames(NativeDocument.prototype)) {
  const method = NativeDocument.prototype[name];
  if (name === 'constructor' || typeof method !== 'function') continue;
  rawNativeMethods[name] = method;
  Object.defineProperty(trackedPrototype, name, {
    configurable: true,
    writable: true,
    value: readOnlyNativeMethods.has(name)
      ? function (...args) {
        if (queued) flushQueue();
        this[trackedState].hooks?.before(name);
        return method.apply(this, args);
      }
      : function (...args) {
        if (queued) flushQueue();
        const state = this[trackedState];
        const hooks = state.hooks;
        if (hooks) hooks.before(name);
        state.version++;
        try { return method.apply(this, args); } finally {
          state.version++;
          if (hooks) hooks.after(name);
        }
      },
  });
}
nativeState.rawMethods = rawNativeMethods;
// Lets PDFContext write queued drawing to its page before reusing a lent
// object without a native call.
nativeState.flushDrawing = () => { if (queued) flushQueue(); };
function trackNative(native) {
  // `hooks` is set by the document's PDFContext once it lends out objects
  // read from the native graph (see core/context.js).
  const state = { version: 0, hooks: undefined };
  nativeVersions.set(native, state);
  Object.setPrototypeOf(native, trackedPrototype);
  native[trackedState] = state;
  return native;
}

const publicReference = reference => operators.PDFRef.of(reference.id, reference.generation);

const StandardFonts = Object.freeze({
  Courier: 'Courier', CourierBold: 'Courier-Bold', CourierOblique: 'Courier-Oblique',
  CourierBoldOblique: 'Courier-BoldOblique', Helvetica: 'Helvetica',
  HelveticaBold: 'Helvetica-Bold', HelveticaOblique: 'Helvetica-Oblique',
  HelveticaBoldOblique: 'Helvetica-BoldOblique', TimesRoman: 'Times-Roman',
  TimesRomanBold: 'Times-Bold', TimesRomanItalic: 'Times-Italic',
  TimesRomanBoldItalic: 'Times-BoldItalic', Symbol: 'Symbol', ZapfDingbats: 'ZapfDingbats',
});
const fontNames = Object.values(StandardFonts);
const AFRelationship = Object.freeze({ Source: 'Source', Data: 'Data', Alternative: 'Alternative', Supplement: 'Supplement', EncryptedPayload: 'EncryptedPayload', FormData: 'EncryptedPayload', Schema: 'Schema', Unspecified: 'Unspecified' });
const pageIds = new WeakMap();
const imageIds = new WeakMap();
const embeddedPageIds = new WeakMap();
// pdf-lib's page sizes in PDF points (1/72 inch), same keys and order.
const PageSizes = {
  "4A0": [4767.87, 6740.79], "2A0": [3370.39, 4767.87], A0: [2383.94, 3370.39],
  A1: [1683.78, 2383.94], A2: [1190.55, 1683.78], A3: [841.89, 1190.55], A4: [595.28, 841.89],
  A5: [419.53, 595.28], A6: [297.64, 419.53], A7: [209.76, 297.64], A8: [147.4, 209.76],
  A9: [104.88, 147.4], A10: [73.7, 104.88], B0: [2834.65, 4008.19], B1: [2004.09, 2834.65],
  B2: [1417.32, 2004.09], B3: [1000.63, 1417.32], B4: [708.66, 1000.63], B5: [498.9, 708.66],
  B6: [354.33, 498.9], B7: [249.45, 354.33], B8: [175.75, 249.45], B9: [124.72, 175.75],
  B10: [87.87, 124.72], C0: [2599.37, 3676.54], C1: [1836.85, 2599.37], C2: [1298.27, 1836.85],
  C3: [918.43, 1298.27], C4: [649.13, 918.43], C5: [459.21, 649.13], C6: [323.15, 459.21],
  C7: [229.61, 323.15], C8: [161.57, 229.61], C9: [113.39, 161.57], C10: [79.37, 113.39],
  RA0: [2437.8, 3458.27], RA1: [1729.13, 2437.8], RA2: [1218.9, 1729.13], RA3: [864.57, 1218.9],
  RA4: [609.45, 864.57], SRA0: [2551.18, 3628.35], SRA1: [1814.17, 2551.18],
  SRA2: [1275.59, 1814.17], SRA3: [907.09, 1275.59], SRA4: [637.8, 907.09], Executive: [521.86, 756],
  Folio: [612, 936], Legal: [612, 1008], Letter: [612, 792], Tabloid: [792, 1224],
};

function finite(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${name} must be a finite number`);
  return value;
}

function imageBytes(value) {
  if (typeof value === 'string') value = Buffer.from(value.replace(/^data:[^,]*;base64,/i, ''), 'base64');
  else if (value instanceof ArrayBuffer) value = new Uint8Array(value);
  if (!(value instanceof Uint8Array)) throw new TypeError('Expected image bytes, ArrayBuffer or base64');
  return value;
}

class PDFImage {
  constructor(document, info) {
    this.doc = document;
    this.width = info.width;
    this.height = info.height;
    imageIds.set(this, info.id);
    this.ref = publicReference(document._native.imageReference(info.id));
  }
  scale(factor) { finite(factor, 'Scale'); return { width: this.width * factor, height: this.height * factor }; }
  scaleToFit(width, height) { return this.scale(Math.min(finite(width, 'Width') / this.width, finite(height, 'Height') / this.height)); }
  size() { return this.scale(1); }
  /** pdf-lib's low-level constructor: an image written by a JS embedder (PngEmbedder, JpegEmbedder) into `ref`. */
  static of(ref, document, embedder) {
    const image = Object.create(PDFImage.prototype);
    Object.assign(image, { ref, doc: document, width: embedder.width, height: embedder.height, embedder, embedTask: undefined });
    return image;
  }
  async embed() {
    if (!this.embedder) return;
    this.embedTask ??= this.embedder.embedIntoContext(this.doc.context, this.ref);
    await this.embedTask;
    this.embedder = undefined;
  }
}

class PDFEmbeddedPage {
  constructor(document, info) {
    this.doc = document;
    this.width = info.width;
    this.height = info.height;
    embeddedPageIds.set(this, info.id);
    this.ref = publicReference(document._native.embeddedPageReference(info.id));
  }
  scale(factor) { finite(factor, 'Scale'); return { width: this.width * factor, height: this.height * factor }; }
  size() { return this.scale(1); }
  async embed() { await this.doc._flushFonts(); this.doc._native.embedPage(embeddedPageIds.get(this)); }
}

function colorComponent(value) {
  finite(value, 'Color component');
  if (value < 0 || value > 1) throw new RangeError('Color components must be between 0 and 1');
}

function rgb(red, green, blue) {
  colorComponent(red); colorComponent(green); colorComponent(blue);
  return { type: 'RGB', red, green, blue };
}

function grayscale(gray) {
  rgb(gray, gray, gray);
  return { type: 'Grayscale', gray };
}

function cmyk(cyan, magenta, yellow, key) {
  rgb(cyan, magenta, yellow);
  grayscale(key);
  return { type: 'CMYK', cyan, magenta, yellow, key };
}

const RotationTypes = { Degrees: 'degrees', Radians: 'radians' };
const ColorTypes = Object.freeze({ Grayscale: 'Grayscale', RGB: 'RGB', CMYK: 'CMYK' });
const BlendMode = Object.freeze(Object.fromEntries(['Normal', 'Multiply', 'Screen', 'Overlay', 'Darken', 'Lighten', 'ColorDodge', 'ColorBurn', 'HardLight', 'SoftLight', 'Difference', 'Exclusion'].map(name => [name, name])));
const LineCapStyle = operators.LineCapStyle;

function colorToComponents(color) {
  colorOptions(color);
  switch (color?.type) {
    case 'RGB': return [color.red, color.green, color.blue];
    case 'Grayscale': return [color.gray];
    case 'CMYK': return [color.cyan, color.magenta, color.yellow, color.key];
    default: throw new TypeError('Expected a color');
  }
}

function componentsToColor(components, scale = 1) {
  if (components?.length === 1) return grayscale(components[0] * scale);
  if (components?.length === 3) return rgb(...components.map(value => value * scale));
  if (components?.length === 4) return cmyk(...components.map(value => value * scale));
  return undefined;
}

function degrees(angle) { return { type: 'degrees', angle: finite(angle, 'Angle') }; }
function radians(angle) { return { type: 'radians', angle: finite(angle, 'Angle') }; }

function colorOptions(color) {
  if (color === undefined) return undefined;
  if (color?.type === 'RGB') {
    const { red, green, blue } = color;
    colorComponent(red); colorComponent(green); colorComponent(blue);
    return { type: 'RGB', red, green, blue, space: 'rgb' };
  }
  if (color?.type === 'Grayscale') return { ...grayscale(color.gray), space: 'gray' };
  if (color?.type === 'CMYK') return { ...cmyk(color.cyan, color.magenta, color.yellow, color.key), space: 'cmyk' };
  throw new TypeError('Expected an RGB, grayscale or CMYK color');
}

function toRadians(rotation) {
  if (rotation === undefined) return 0;
  if (!rotation || !['degrees', 'radians'].includes(rotation.type)) throw new TypeError('Expected a rotation');
  const angle = finite(rotation.angle, 'Angle');
  return rotation.type === 'degrees' ? angle * (Math.PI / 180) : angle;
}


// Hot drawing calls pass their options packed as numbers (one native call,
// no per-field property lookups). Any value the packing cannot represent
// exactly (wrong types, null, unknown names) takes the object path, so
// validation and error messages stay the same.
const blendModeIndexes = new Map(['Normal', 'Multiply', 'Screen', 'Overlay', 'Darken', 'Lighten', 'ColorDodge', 'ColorBurn', 'HardLight', 'SoftLight', 'Difference', 'Exclusion'].map((name, index) => [name, index]));
// Natively a JS Float64Array is passed as is; under wasm the array is a view
// on linear memory (recreated when memory grows), which emnapi passes
// without copying.
const packedLength = 32768;
const wasmMemory = binding.wasmMemory;
const packedAddress = wasmMemory ? binding.packedScratchAddress() : 0;
let packed = wasmMemory ? new Float64Array(wasmMemory.buffer, packedAddress, packedLength) : new Float64Array(packedLength);
// Drawing calls whose numbers are all in range (so drawing cannot fail) are
// queued, each as [page id, kind, count, numbers], and drawn in one native
// call right before the next native call of any kind. Others flush the
// queue and draw at once, so their errors surface where they are made.
let queued = 0;
let queuedNative;
let o = 0; // where the call being packed starts
function flushQueue() {
  if (!queued) return;
  const native = queuedNative;
  const count = queued;
  queued = 0;
  queuedNative = undefined;
  if (wasmMemory) native.drawPackedScratchBatch(count);
  else native.drawPackedBatch(packed, count);
  refreshPacked();
}
function reserveQueue() {
  refreshPacked();
  if (queued + 3 + 64 > packedLength) flushQueue();
  o = queued + 3;
}
function queueable(kind, count) {
  const v = packed;
  const b = o;
  for (let index = b; index < b + count; index++) if (!Number.isFinite(v[index])) return false;
  if (kind === 2) return v[b + 4] >= 0 && (v[b + 10] === 0 || (v[b + 11] >= 0 && v[b + 11] <= 1)) && v[b + 13] >= 0 && v[b + 14] <= 2 && v[b + 15] === 0;
  return Math.abs(v[b + 2]) < 1e300 && Math.abs(v[b + 3]) < 1e300 && v[b + 14] >= 0
    && (v[b + 18] === 0 || (v[b + 19] >= 0 && v[b + 19] <= 1)) && (v[b + 20] === 0 || (v[b + 21] >= 0 && v[b + 21] <= 1))
    && v[b + 23] >= 0 && v[b + 24] <= 2 && v[b + 25] === 0;
}
function drawPacked(native, id, kind, count) {
  if (queueable(kind, count)) {
    if (queued && queuedNative !== native) {
      const start = o;
      flushQueue();
      packed.copyWithin(3, start, start + count);
      o = 3;
    }
    packed[queued] = id; packed[queued + 1] = kind; packed[queued + 2] = count;
    queuedNative = native;
    queued += 3 + count;
    return;
  }
  const start = o;
  flushQueue();
  if (start) packed.copyWithin(0, start, start + count);
  if (wasmMemory) native.drawPackedScratch(id, kind, count);
  else native.drawPacked(id, kind, packed, count);
}
function refreshPacked() {
  if (wasmMemory && packed.buffer !== wasmMemory.buffer) packed = new Float64Array(wasmMemory.buffer, packedAddress, packedLength);
}
const maxPackedDashes = 32;
const numberOr = (value, fallback) => value === undefined ? fallback : typeof value === 'number' ? value : NaN;
// Packs a user color, validated as colorOptions does; false when the
// object path must handle (and reject) it.
function packColor(at, color) {
  if (color === undefined) { packed[o + at] = -1; return true; }
  switch (color?.type) {
    case 'RGB': {
      const { red, green, blue } = color;
      colorComponent(red); colorComponent(green); colorComponent(blue);
      packed[o + at] = 0; packed[o + at + 1] = red; packed[o + at + 2] = green; packed[o + at + 3] = blue; return true;
    }
    case 'Grayscale': {
      const { gray } = color;
      colorComponent(gray);
      packed[o + at] = 1; packed[o + at + 1] = gray; return true;
    }
    case 'CMYK': {
      const { cyan, magenta, yellow, key } = color;
      colorComponent(cyan); colorComponent(magenta); colorComponent(yellow); colorComponent(key);
      packed[o + at] = 2; packed[o + at + 1] = cyan; packed[o + at + 2] = magenta; packed[o + at + 3] = yellow; packed[o + at + 4] = key; return true;
    }
    default: return false;
  }
}
function packOptional(at, value) {
  if (value === undefined) { packed[o + at] = 0; return true; }
  if (typeof value !== 'number') return false;
  packed[o + at] = 1; packed[o + at + 1] = value; return true;
}
function packBlend(at, value) {
  if (value === undefined) { packed[o + at] = -1; return true; }
  const index = blendModeIndexes.get(value);
  if (index === undefined) return false;
  packed[o + at] = index; return true;
}
function packLineCap(at, value) {
  if (value === undefined) { packed[o + at] = -1; return true; }
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) return false;
  packed[o + at] = value; return true;
}
function packDashes(at, dashes) {
  if (dashes === undefined) { packed[o + at] = 0; return at + 1; }
  if (!Array.isArray(dashes) || dashes.length > maxPackedDashes) return -1;
  packed[o + at] = dashes.length;
  for (let index = 0; index < dashes.length; index++) {
    if (typeof dashes[index] !== 'number') return -1;
    packed[o + at + 1 + index] = dashes[index];
  }
  return at + 1 + dashes.length;
}
const isNumberOrUndefined = value => value === undefined || typeof value === 'number';
// Packs rectangle/ellipse options (as nativeShape would build them, with
// `width`/`height` given). Returns the packed length, or -1 to use the
// object path.
function packShape(options, page, width, height) {
  reserveQueue();
  const x = options.x ?? page.getX();
  const y = options.y ?? page.getY();
  if (typeof x !== 'number' || typeof y !== 'number' || !isNumberOrUndefined(width) || !isNumberOrUndefined(height)) return -1;
  if (!isNumberOrUndefined(options.borderWidth) || !isNumberOrUndefined(options.borderDashPhase)) return -1;
  if (!packColor(4, options.color) || !packColor(9, options.borderColor)) return -1;
  packed[o + 0] = x; packed[o + 1] = y; packed[o + 2] = numberOr(width, 150); packed[o + 3] = numberOr(height, 100);
  packed[o + 14] = numberOr(options.borderWidth, 0);
  packed[o + 15] = toRadians(options.rotate); packed[o + 16] = toRadians(options.xSkew); packed[o + 17] = toRadians(options.ySkew);
  if (!packOptional(18, options.opacity) || !packOptional(20, options.borderOpacity) || !packBlend(22, options.blendMode) || !packLineCap(24, options.borderLineCap)) return -1;
  packed[o + 23] = numberOr(options.borderDashPhase, 0);
  return packDashes(25, options.borderDashArray);
}
function packLine(options) {
  reserveQueue();
  const { start, end } = options;
  if (start === null || typeof start !== 'object' || end === null || typeof end !== 'object') return -1;
  if (typeof start.x !== 'number' || typeof start.y !== 'number' || typeof end.x !== 'number' || typeof end.y !== 'number') return -1;
  if (!isNumberOrUndefined(options.thickness) || !isNumberOrUndefined(options.dashPhase)) return -1;
  if (!packColor(5, options.color)) return -1;
  packed[o + 0] = start.x; packed[o + 1] = start.y; packed[o + 2] = end.x; packed[o + 3] = end.y; packed[o + 4] = numberOr(options.thickness, 1);
  if (!packOptional(10, options.opacity) || !packBlend(12, options.blendMode) || !packLineCap(14, options.lineCap)) return -1;
  packed[o + 13] = numberOr(options.dashPhase, 0);
  return packDashes(15, options.dashArray);
}

// pdf-lib fills shapes black only when the options name neither color: a
// key present with the value undefined means no fill.
function defaultFill(options) {
  if (options === null || typeof options !== 'object' || 'color' in options || 'borderColor' in options) return options;
  return { ...options, color: black };
}
const black = Object.freeze(rgb(0, 0, 0));

function nativeShape(options, page) {
  return {
    ...options, x: options.x ?? page.getX(), y: options.y ?? page.getY(),
    color: colorOptions(options.color), borderColor: colorOptions(options.borderColor),
    rotate: toRadians(options.rotate), xSkew: toRadians(options.xSkew), ySkew: toRadians(options.ySkew),
  };
}

// Mirrors upstream's assertIs for primitive type names (message included).
function assertPrimitive(value, name, type) {
  if (typeof value === type) return;
  const actual = value === null ? 'null' : typeof value;
  throw new TypeError(`\`${name}\` must be of type \`${type}\`, but was actually of type \`${actual}\``);
}


// pdf-lib's ByteStream position: line and column count from 0, lines end at \n.
function bytePosition(bytes, offset) {
  let line = 0;
  let lineStart = 0;
  for (let index = 0; index < offset; index++) if (bytes[index] === 10) { line++; lineStart = index + 1; }
  return { line, column: offset - lineStart, offset };
}

class PDFFont {
  constructor(document, name, id, metricId = id) { this.doc = document; this.name = name; this.id = id; this.ref = publicReference(document._native.fontReference(id)); standardFontIds.set(this, metricId); }
  encodeText(text) {
    if (typeof text !== 'string') throw new TypeError('Expected text');
    const state = customFontStates.get(this);
    return operators.PDFHexString.of(state ? binding.encodeGlyphs(state.encode(text)) : binding.encodeFontText(standardFontIds.get(this), text));
  }
  widthOfTextAtSize(text, size) {
    const state = customFontStates.get(this);
    return state ? state.width(text, finite(size, 'Font size')) : binding.fontWidth(standardFontIds.get(this), text, finite(size, 'Font size'));
  }
  heightAtSize(size, options = {}) {
    if (options.descender !== undefined && typeof options.descender !== 'boolean') throw new TypeError('Expected a boolean descender option');
    return customFontStates.has(this) ? this.doc._native.customFontHeight(this.id, finite(size, 'Font size'), options.descender ?? true) : binding.fontHeight(standardFontIds.get(this), finite(size, 'Font size'), options.descender ?? true);
  }
  sizeAtHeight(height) { return customFontStates.has(this) ? this.doc._native.customFontSizeAtHeight(this.id, finite(height, 'Font height')) : binding.fontSizeAtHeight(standardFontIds.get(this), finite(height, 'Font height')); }
  getCharacterSet() { return customFontStates.has(this) ? [...customFontStates.get(this).font.characterSet] : binding.fontCharacterSet(standardFontIds.get(this)); }
  async embed() { await customFontStates.get(this)?.embed(); }
}

class PDFPage {
  #document;
  #id;
  #position = { x: 0, y: 0 };
  #font;
  #fontSize = 24;
  #lineHeight = 24;
  #fontColor = rgb(0, 0, 0);

  constructor(document, id, ref) { this.#document = document; this.#id = id; this.ref = ref ?? publicReference(document._native.pageReference(id)); pageIds.set(this, id); }
  /** pdf-lib's low-level constructor. Pages belong to their document, so this returns the document's page with `ref`. */
  static of(leafNode, ref, document) {
    const page = document.getPages().find(candidate => candidate.ref.objectNumber === ref?.objectNumber && candidate.ref.generationNumber === ref?.generationNumber);
    if (!page) throw new Error(`PDFPage.of: ${ref} is not a page of this document`);
    return page;
  }
  /** pdf-lib's PDFPageLeaf over this page's dictionary as it would be saved now; entry edits reach the page. */
  get node() { return this.#document.context.lookup(this.ref); }
  get doc() { return this.#document; }
  getSize() { return this.doc._native.getSize(this.#id); }
  getWidth() { return this.getSize().width; }
  getHeight() { return this.getSize().height; }
  setSize(width, height) { this.doc._native.setSize(this.#id, width, height); }
  setWidth(width) { this.setSize(width, this.getHeight()); }
  setHeight(height) { this.setSize(this.getWidth(), height); }
  getRotation() { return degrees(this.doc._native.getRotation(this.#id)); }
  setRotation(rotation) {
    if (!rotation || !['degrees', 'radians'].includes(rotation.type)) throw new TypeError('Expected a rotation');
    const angle = rotation.type === 'radians' ? rotation.angle * 180 / Math.PI : rotation.angle;
    finite(angle, 'Angle');
    if (angle % 90 !== 0) throw new RangeError('Page rotation must be a multiple of 90');
    this.doc._native.setRotation(this.#id, angle);
  }
  getPosition() { return { ...this.#position }; }
  getX() { return this.#position.x; }
  getY() { return this.#position.y; }
  moveTo(x, y) { this.#position = { x: finite(x, 'x'), y: finite(y, 'y') }; }
  moveUp(amount) { this.moveTo(this.getX(), this.getY() + finite(amount, 'amount')); }
  moveDown(amount) { this.moveUp(-finite(amount, 'amount')); }
  moveRight(amount) { this.moveTo(this.getX() + finite(amount, 'amount'), this.getY()); }
  moveLeft(amount) { this.moveRight(-finite(amount, 'amount')); }
  resetPosition() { this.doc._native.resetPosition(this.#id); this.moveTo(0, 0); }
  translateContent(horizontal, vertical) { this.doc._native.transformContent(this.#id, finite(horizontal, 'x'), finite(vertical, 'y'), true); }
  scaleContent(horizontal, vertical) { this.doc._native.transformContent(this.#id, finite(horizontal, 'x'), finite(vertical, 'y'), false); }
  scaleAnnotations(horizontal, vertical) { this.doc._native.scaleAnnotations(this.#id, finite(horizontal, 'x'), finite(vertical, 'y')); }
  scale(horizontal, vertical) { this.doc._native.scalePage(this.#id, finite(horizontal, 'x'), finite(vertical, 'y')); }
  getMediaBox() { return this.doc._native.getBox(this.#id, 0); }
  getCropBox() { return this.doc._native.getBox(this.#id, 1); }
  getBleedBox() { return this.doc._native.getBox(this.#id, 2); }
  getTrimBox() { return this.doc._native.getBox(this.#id, 3); }
  getArtBox() { return this.doc._native.getBox(this.#id, 4); }
  setMediaBox(horizontal, vertical, width, height) { this.doc._native.setBox(this.#id, 0, { x: horizontal, y: vertical, width, height }); }
  setCropBox(horizontal, vertical, width, height) { this.doc._native.setBox(this.#id, 1, { x: horizontal, y: vertical, width, height }); }
  setBleedBox(horizontal, vertical, width, height) { this.doc._native.setBox(this.#id, 2, { x: horizontal, y: vertical, width, height }); }
  setTrimBox(horizontal, vertical, width, height) { this.doc._native.setBox(this.#id, 3, { x: horizontal, y: vertical, width, height }); }
  setArtBox(horizontal, vertical, width, height) { this.doc._native.setBox(this.#id, 4, { x: horizontal, y: vertical, width, height }); }
  setFont(font) {
    if (!(font instanceof PDFFont) || font.doc !== this.doc) throw new TypeError('Font belongs to another document');
    this.#font = font;
    // As in pdf-lib, the selected font joins the page resources right away.
    this.#document._native.selectPageFont(this.#id, font.id);
  }
  setFontSize(size) {
    finite(size, 'Font size');
    this.#fontSize = size;
  }
  setFontColor(color) { colorOptions(color); this.#fontColor = color; }
  setLineHeight(height) { this.#lineHeight = finite(height, 'Line height'); }
  drawText(text, options = {}) {
    if (typeof text !== 'string') throw new TypeError('Text must be a string');
    if (options.size !== undefined) finite(options.size, 'Font size');
    if (options.lineHeight !== undefined) finite(options.lineHeight, 'Line height');
    const font = options.font ?? this.#font;
    if (font && (!(font instanceof PDFFont) || font.doc !== this.doc)) throw new TypeError('Font belongs to another document');
    const state = customFontStates.get(font);
    if (!state && this.#drawTextPacked(text, options, font)) return;
    const nativeOptions = {
      x: options.x ?? this.getX(), y: options.y ?? this.getY(), size: options.size || this.#fontSize,
      font: font?.id ?? 4, color: colorOptions(options.color ?? this.#fontColor),
      lineHeight: options.lineHeight || this.#lineHeight,
      maxWidth: options.maxWidth, wordBreaks: options.wordBreaks ?? this.doc.defaultWordBreaks,
      rotate: toRadians(options.rotate), xSkew: toRadians(options.xSkew), ySkew: toRadians(options.ySkew),
      opacity: options.opacity, blendMode: options.blendMode,
    };
    if (state) {
      this.doc._native.validateTextOptions(this.#id, nativeOptions);
      const lines = state.lines(text, nativeOptions.size, options.maxWidth, nativeOptions.wordBreaks).map(line => state.encode(line));
      this.doc._native.drawGlyphLines(this.#id, lines, nativeOptions);
    } else this.doc._native.drawText(this.#id, text, nativeOptions);
  }
  // drawText for a standard font with its numbers packed (see packedText
  // in src/lib.zig); false when the object path must handle the options.
  #drawTextPacked(text, options, font) {
    if (nativeState.packedDrawing === false) return false;
    const x = options.x ?? this.getX();
    const y = options.y ?? this.getY();
    const size = options.size || this.#fontSize;
    const lineHeight = options.lineHeight || this.#lineHeight;
    const { maxWidth, opacity } = options;
    if (typeof x !== 'number' || typeof y !== 'number' || typeof size !== 'number' || typeof lineHeight !== 'number') return false;
    if (!isNumberOrUndefined(maxWidth) || !isNumberOrUndefined(opacity)) return false;
    const wordBreaks = options.wordBreaks ?? this.doc.defaultWordBreaks;
    if (!Array.isArray(wordBreaks)) return false;
    for (let index = 0; index < wordBreaks.length; index++) if (typeof wordBreaks[index] !== 'string') return false;
    flushQueue();
    refreshPacked();
    o = 0;
    if (!packColor(4, options.color ?? this.#fontColor) || !packOptional(13, opacity) || !packBlend(15, options.blendMode)) return false;
    const rotate = toRadians(options.rotate), xSkew = toRadians(options.xSkew), ySkew = toRadians(options.ySkew);
    packed[0] = x; packed[1] = y; packed[2] = size; packed[3] = font?.id ?? 4; packed[9] = lineHeight;
    packed[10] = rotate; packed[11] = xSkew; packed[12] = ySkew;
    if (maxWidth === undefined) packed[16] = 0; else { packed[16] = 1; packed[17] = maxWidth; }
    const breaks = wordBreaks.length === 1 && wordBreaks[0] === ' ' ? null : wordBreaks;
    if (wasmMemory) this.doc._native.drawTextPackedScratch(this.#id, text, breaks);
    else this.doc._native.drawTextPacked(this.#id, text, packed, breaks);
    return true;
  }
  // Options pdf-lib does not know are ignored, as pdf-lib does.
  drawRectangle(options = {}) {
    options = defaultFill(options);
    const count = nativeState.packedDrawing === false ? -1 : packShape(options, this, options.width, options.height);
    if (count >= 0) drawPacked(this.doc._native, this.#id, 0, count);
    else {
      this.doc._native.drawRectangle(this.#id, nativeShape(options, this));
    }
  }
  drawSquare(options = {}) {
    const { size = 100, ...rest } = options;
    this.drawRectangle({ ...rest, width: size, height: size });
  }
  drawLine(options) {
    const count = nativeState.packedDrawing === false || options === null || typeof options !== 'object' ? -1 : packLine(options);
    if (count >= 0) drawPacked(this.doc._native, this.#id, 2, count);
    else {
      this.doc._native.drawLine(this.#id, { ...options, color: colorOptions(options.color) });
    }
  }
  drawEllipse(options = {}) {
    options = defaultFill(options);
    const xScale = options.xScale === undefined ? 100 : options.xScale;
    const yScale = options.yScale === undefined ? 100 : options.yScale;
    const count = nativeState.packedDrawing === false ? -1 : packShape(options, this, xScale, yScale);
    if (count >= 0) drawPacked(this.doc._native, this.#id, 1, count);
    else {
      const { xScale: _x, yScale: _y, ...rest } = options;
      this.doc._native.drawEllipse(this.#id, { ...nativeShape(rest, this), width: xScale, height: yScale });
    }
  }
  drawCircle(options = {}) {
    const { size = 100, ...rest } = options;
    this.drawEllipse({ ...rest, xScale: size, yScale: size });
  }
  drawSvgPath(path, options = {}) {
    if (typeof path !== 'string') throw new TypeError('Expected an SVG path string');
    const { scale = 1, ...style } = options;
    if (!('color' in options) && !('borderColor' in options)) style.borderColor = rgb(0, 0, 0);
    this.doc._native.drawSvgPath(this.#id, path, nativeShape(style, this), finite(scale, 'Scale'));
  }
  pushOperators(...values) {
    if (values.some(value => !(value instanceof operators.PDFOperator))) throw new TypeError('Expected PDFOperator instances');
    if (values.length === 0) return;
    const serialized = Buffer.alloc(values.reduce((size, value) => size + value.sizeInBytes() + 1, 0));
    let offset = 0;
    for (const value of values) {
      offset += value.copyBytesInto(serialized, offset);
      serialized[offset++] = 10;
    }
    this.doc._native.pushOperators(this.#id, serialized);
  }
  drawImage(image, options = {}) {
    if (!(image instanceof PDFImage) || image.doc !== this.doc) throw new TypeError('Image belongs to another document');
    this.doc._native.drawImage(this.#id, imageIds.get(image), {
      ...options, x: options.x ?? this.getX(), y: options.y ?? this.getY(),
      width: options.width ?? image.width, height: options.height ?? image.height,
      rotate: toRadians(options.rotate), xSkew: toRadians(options.xSkew), ySkew: toRadians(options.ySkew),
    });
  }
  drawPage(embeddedPage, options = {}) {
    if (!(embeddedPage instanceof PDFEmbeddedPage) || embeddedPage.doc !== this.doc) throw new TypeError('Embedded page belongs to another document');
    for (const name of ['width', 'height', 'xScale', 'yScale']) if (options[name] !== undefined) finite(options[name], name);
    this.doc._native.drawPage(this.#id, embeddedPageIds.get(embeddedPage), {
      x: options.x ?? this.getX(), y: options.y ?? this.getY(),
      width: options.width !== undefined ? options.width / embeddedPage.width : options.xScale ?? 1,
      height: options.height !== undefined ? options.height / embeddedPage.height : options.yScale ?? 1,
      rotate: toRadians(options.rotate), xSkew: toRadians(options.xSkew), ySkew: toRadians(options.ySkew),
      opacity: options.opacity, blendMode: options.blendMode,
    });
  }
}

class PDFDocument {
  _customFonts = [];
  #fontkit;
  #form;
  #attachments = [];
  #scripts = [];
  defaultWordBreaks = [' '];
  #pages = new Map();
  #pageIds;
  // Loaded pages not wrapped yet: [id, reference id, generation, ...].
  #pending;
  #root;
  constructor() {
    const native = adoptedNative ?? new NativeDocument();
    adoptedNative = undefined;
    this._native = trackNative(native);
    this.context = new contextObjects.PDFContext(this);
  }
  #pageFor(id) {
    if (this.#pending !== undefined) this.#wrapPending();
    return this.#pages.get(id);
  }
  #wrapPending() {
    const pending = this.#pending;
    this.#pending = undefined;
    for (let index = 0; index < pending.length; index += 3) {
      if (!this.#pages.has(pending[index])) this.#pages.set(pending[index], new PDFPage(this, pending[index], operators.PDFRef.of(pending[index + 1], pending[index + 2])));
    }
  }
  /** pdf-lib's PDFCatalog over the document's catalog dictionary (read from and written to the native graph). */
  get catalog() { return this.context.lookup(this._rootRef()); }
  _rootRef() { return this.#root ??= publicReference(this._native.ensureCatalogObject()); }
  _pageIdForRef(reference) {
    if (this.#pending !== undefined) this.#wrapPending();
    for (const [id, page] of this.#pages) if (page.ref === reference) return id;
    return undefined;
  }
  static async create(options = {}) {
    const document = new PDFDocument();
    if (options.updateMetadata === undefined || options.updateMetadata) document.#updateInfo();
    return document;
  }
  static async load(input, options = {}) {
    const { ignoreEncryption = false, parseSpeed = 100, throwOnInvalidObject = false, capNumbers = false } = options;
    assertPrimitive(ignoreEncryption, 'ignoreEncryption', 'boolean');
    // parseSpeed only sets how often pdf-lib's parser yields; parsing here is
    // native and synchronous, so any number is accepted.
    assertPrimitive(parseSpeed, 'parseSpeed', 'number');
    assertPrimitive(throwOnInvalidObject, 'throwOnInvalidObject', 'boolean');
    if (typeof input === 'string') {
      input = Buffer.from(input.replace(/^data:application\/pdf;base64,/, ''), 'base64');
    } else if (input instanceof ArrayBuffer) input = new Uint8Array(input);
    if (!(input instanceof Uint8Array)) throw new TypeError('Expected PDF bytes, an ArrayBuffer or base64');
    if (throwOnInvalidObject) {
      // pdf-lib parses every object while loading; bm-pdf parses lazily, so
      // this option scans the file once the way pdf-lib's parser does.
      const offset = NativeDocument.firstInvalidObject(input);
      if (offset !== null) throw new Error(`Trying to parse invalid object: ${JSON.stringify(bytePosition(input, offset))})`);
    }
    if (capNumbers) {
      // Numbers above Number.MAX_SAFE_INTEGER read (and save) as that value.
      const capped = binding.capLargeNumbers(input);
      if (capped !== null) input = capped;
    }
    let native;
    try {
      native = ignoreEncryption ? NativeDocument.loadWithOptions(input, true) : NativeDocument.load(input);
    } catch (error) {
      if (error?.code === 'EncryptedPdf' && !(error instanceof errors.EncryptedPDFError)) throw new errors.EncryptedPDFError();
      throw error;
    }
    adoptedNative = native;
    const document = new PDFDocument();
    const version = document._native.contextHeaderVersion();
    document.context.header = documentStructures.PDFHeader.forVersion(parseInt(version.major, 10), parseInt(version.minor, 10));
    // Pages are wrapped when first asked for.
    document.#pending = document._native.pageIdsAndReferences();
    if (options.updateMetadata === undefined || options.updateMetadata) document.#updateInfo();
    // The engine keeps the input and an index of it.
    nativeState.reportNativeMemory(document, 2 * input.length);
    nativeState.inputSizes.set(document, input.length);
    await settleNativeMemory(input.length);
    return document;
  }
  /** True when the trailer references an encryption dictionary (loaded with `ignoreEncryption`). */
  get isEncrypted() { return this._native.isEncrypted(); }
  #updateInfo() {
    const producer = 'pdf-lib (https://github.com/Hopding/pdf-lib)';
    // Producer and ModDate are set; Creator and CreationDate where absent.
    // Upstream checks presence, not validity: an empty Creator or an
    // unparsable (e.g. still-encrypted) CreationDate is kept.
    this._native.updateInfo(producer, pdfDateNow());
  }
  getPageCount() { return this._native.getPageCount(); }
  getForm() {
    this.#form ??= new forms.PDFForm(this);
    if (this.#form.hasXFA()) {
      console.warn('Removing XFA form data as pdf-lib does not support reading or writing XFA');
      this.#form.deleteXFA();
    }
    return this.#form;
  }
  _addCheckBoxWidget(reference, page, options) {
    const prepared = this._fieldWidgetOptions(page, options, 50);
    this._native.addCheckBoxWidget(reference, prepared.pageId, prepared.options);
  }
  _addRadioWidget(reference, option, page, options) {
    const defaults = { ...options };
    for (const [key, fallback] of Object.entries({ textColor: rgb(0, 0, 0), backgroundColor: rgb(1, 1, 1), borderColor: rgb(0, 0, 0), borderWidth: 1 })) {
      if (defaults[key] === null) throw new TypeError(`Invalid ${key}`);
      defaults[key] ??= fallback;
    }
    const prepared = this._fieldWidgetOptions(page, defaults, 50);
    this._native.addRadioWidget(reference, prepared.pageId, prepared.options, option);
  }
  _preparePushButtonWidget(page, options) {
    options ??= {};
    for (const key of ['x', 'y', 'width', 'height', 'borderWidth']) if (options[key] !== undefined) finite(options[key], key);
    for (const key of ['textColor', 'backgroundColor', 'borderColor']) if (options[key] !== undefined) colorOptions(options[key]);
    const width = options.borderWidth ?? 0;
    return this._fieldWidgetOptions(page, {
      ...options, x: (options.x ?? 0) - width / 2, y: (options.y ?? 0) - width / 2,
      borderWidth: width, borderColor: options.borderColor,
      textColor: options.textColor ?? rgb(0, 0, 0), backgroundColor: options.backgroundColor ?? rgb(0.75, 0.75, 0.75),
    }, 100);
  }
  _validateFormFont(font) {
    if (!(font instanceof PDFFont) || font.doc !== this) throw new TypeError('Font belongs to another document');
  }
  // The standard font a form font measures with, or undefined for a custom font.
  _standardFontMetrics(font) { return customFontStates.has(font) ? undefined : standardFontIds.get(font); }
  _setFieldImage(reference, image, alignment) {
    if (!(image instanceof PDFImage) || image.doc !== this) throw new TypeError('Image belongs to another document');
    this._native.setFieldImage(reference, imageIds.get(image), alignment === 1 ? 1 : alignment === 2 ? 2 : 0);
  }
  _fieldWidgetOptions(page, options, width, height = 50) {
    if (!(page instanceof PDFPage) || page.doc !== this) throw new TypeError('Widget page belongs to another document');
    if (options.font !== undefined && !(options.font instanceof PDFFont)) throw new TypeError('Expected a font');
    if (options.hidden !== undefined && typeof options.hidden !== 'boolean') throw new TypeError('Expected hidden boolean');
    let rotate = 0;
    if (options.rotate !== undefined) {
      toRadians(options.rotate);
      rotate = options.rotate.type === 'degrees' ? options.rotate.angle : options.rotate.angle * 180 / Math.PI;
    }
    const color = (key, fallback) => key in options ? colorOptions(options[key]) ?? null : colorOptions(fallback);
    return { pageId: pageIds.get(page), options: {
      x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? width, height: options.height ?? height,
      borderWidth: 'borderWidth' in options ? options.borderWidth ?? 0 : 1, hidden: options.hidden ?? false, rotate,
      textColor: color('textColor', rgb(0, 0, 0)), backgroundColor: color('backgroundColor', rgb(1, 1, 1)), borderColor: color('borderColor', rgb(0, 0, 0)),
    } };
  }
  getPageIndices() { return Array.from({ length: this.getPageCount() }, (_, index) => index); }
  getPages() { return Array.from(this.#pageIdList(), id => this.#pageFor(id)); }
  // The page ids in order, read again only after the document changed, so
  // getPage(i) in a loop does not list every page each time.
  #pageIdList() {
    const version = nativeState.versionOf(this._native);
    const cached = this.#pageIds;
    if (cached && version !== undefined && cached.version === version) return cached.ids;
    const ids = this._native.getPageIds();
    this.#pageIds = { version, ids };
    return ids;
  }
  findPageForAnnotationRef(reference) {
    const representable = reference instanceof operators.PDFRef && Number.isInteger(reference.objectNumber) && reference.objectNumber >= 0 && reference.objectNumber <= 0xffffffff && Number.isInteger(reference.generationNumber) && reference.generationNumber >= 0 && reference.generationNumber <= 0xffff;
    const id = this._native.findAnnotationPage(representable ? { id: reference.objectNumber, generation: reference.generationNumber } : null);
    return id == null ? undefined : this.#pageFor(id);
  }
  getPage(index) {
    // The cached page list gives the count: no engine call per page.
    const ids = this.#pageIdList();
    if (!Number.isInteger(index) || index < 0 || index >= ids.length) throw new RangeError('Page index out of range');
    return this.#pageFor(ids[index]);
  }
  #checkIndex(index, insertion) {
    if (!Number.isInteger(index) || index < 0 || index >= this.getPageCount() + Number(insertion)) {
      throw new RangeError('Page index out of range');
    }
  }
  addPage(size = PageSizes.A4) {
    if (size instanceof PDFPage && size.doc === this) {
      this._native.appendExistingPage(pageIds.get(size));
      return size;
    }
    return this.insertPage(this.getPageCount(), size);
  }
  insertPage(index, size = PageSizes.A4) {
    this.#checkIndex(index, true);
    if (size instanceof PDFPage) {
      if (size.doc !== this) throw new errors.ForeignPageError();
      this._native.insertExistingPage(index, pageIds.get(size));
      return size;
    }
    if (!Array.isArray(size) || size.length !== 2) throw new TypeError('Expected [width, height]');
    const id = this._native.insertPage(index, size[0], size[1]);
    const page = new PDFPage(this, id);
    this.#pages.set(id, page);
    return page;
  }
  removePage(index) {
    if (this.getPageCount() === 0) throw new errors.RemovePageFromEmptyDocumentError();
    this.#checkIndex(index, false);
    this._native.removePage(index);
  }
  async copyPages(source, indices) {
    if (!(source instanceof PDFDocument)) throw new TypeError('Expected a source PDFDocument');
    const sourcePages = source.getPageCount();
    if (!Array.isArray(indices) || indices.some(index => !Number.isInteger(index) || index < 0 || index >= sourcePages)) {
      throw new RangeError('Expected valid source page indices');
    }
    // Flush only what is pending, so an unchanged source keeps its version
    // and the native side can reuse its parsed copy of the source.
    await source._flushFonts();
    if (source._native.hasPendingEmbeds()) source._native.flush();
    source._flushAssets();
    source.context._flushToNative();
    const copied = this._native.copyPagesWithReferences(source._native, indices, (nativeState.versionOf(source._native) ?? -1) + 1);
    const pages = new Array(copied.length / 3);
    for (let index = 0; index < copied.length; index += 3) {
      const page = new PDFPage(this, copied[index], operators.PDFRef.of(copied[index + 1], copied[index + 2]));
      this.#pages.set(copied[index], page);
      pages[index / 3] = page;
    }
    return pages;
  }
  async copy() {
    const document = await PDFDocument.create();
    const pages = await document.copyPages(this, this.getPageIndices());
    for (const page of pages) document.addPage(page);
    for (const field of ['Author', 'CreationDate', 'Creator', 'ModificationDate', 'Producer', 'Subject', 'Title']) {
      const value = this[`get${field}`]();
      if (value !== undefined) document[`set${field}`](value);
    }
    document.defaultWordBreaks = this.defaultWordBreaks;
    return document;
  }
  async embedFont(name, options = {}) {
    if (options.subset !== undefined && typeof options.subset !== 'boolean') throw new TypeError('Expected subset boolean');
    if (options.customName !== undefined && typeof options.customName !== 'string') throw new TypeError('Expected custom font name');
    const id = fontNames.indexOf(name);
    if (id >= 0) {
      return this.embedStandardFont(name, options.customName);
    }
    if (!this.#fontkit) throw new errors.FontkitNotRegisteredError();
    const state = await CustomFont.create(this, this.#fontkit, imageBytes(name), options);
    const font = new PDFFont(this, state.font.postscriptName || 'Font', state.id);
    customFontStates.set(font, state);
    this._customFonts.push(state);
    return font;
  }
  registerFontkit(fontkit) {
    if (!fontkit || typeof fontkit.create !== 'function') throw new TypeError('Expected a fontkit instance');
    this.#fontkit = fontkit;
  }
  async _flushFonts() { for (const font of this._customFonts) await font.embed(); }
  async embedPng(input) { return new PDFImage(this, this._native.embedImage(imageBytes(input), false)); }
  async embedJpg(input) { return new PDFImage(this, this._native.embedImage(imageBytes(input), true)); }
  async embedPdf(input, indices = [0]) {
    const source = input instanceof PDFDocument ? input : await PDFDocument.load(input);
    if (!Array.isArray(indices) || indices.some(index => !Number.isInteger(index) || index < 0 || index >= source.getPageCount())) throw new RangeError('Expected valid source page indices');
    return this.embedPages(indices.map(index => source.getPage(index)));
  }
  async embedPage(page, boundingBox, transformationMatrix) { return (await this.embedPages([page], [boundingBox], [transformationMatrix]))[0]; }
  async embedPages(pages, boundingBoxes = [], transformationMatrices = []) {
    if (!Array.isArray(pages) || pages.some(page => !(page instanceof PDFPage))) throw new TypeError('Expected PDFPage[]');
    if (!Array.isArray(boundingBoxes) || !Array.isArray(transformationMatrices)) throw new TypeError('Expected bounding box and matrix arrays');
    if (pages.length === 0) return [];
    const source = pages[0].doc;
    if (pages.some(page => page.doc !== source)) throw new errors.PageEmbeddingMismatchedContextError();
    const options = pages.map((page, index) => {
      const boundingBox = boundingBoxes[index];
      if (boundingBox !== undefined) {
        for (const name of ['left', 'bottom', 'right', 'top']) finite(boundingBox?.[name], name);
      }
      const transformationMatrix = transformationMatrices[index];
      if (transformationMatrix !== undefined) {
        if (!Array.isArray(transformationMatrix) || transformationMatrix.length !== 6) throw new TypeError('Expected a six-number transformation matrix');
        transformationMatrix.forEach(value => finite(value, 'Matrix element'));
      }
      return { page: pageIds.get(page), boundingBox, transformationMatrix };
    });
    if (source !== this) await source._flushFonts();
    source.context._flushToNative();
    return this._native.embedPages(source._native, options).map(info => new PDFEmbeddedPage(this, info));
  }
  async attach(input, name, options = {}) {
    if (typeof name !== 'string') throw new TypeError('Expected attachment name');
    for (const key of ['mimeType', 'description']) {
      const value = options[key];
      if (value !== undefined && typeof value !== 'string') throw new TypeError(`Expected ${key} string`);
    }
    for (const key of ['creationDate', 'modificationDate']) {
      const value = options[key];
      if (value !== undefined && !(value instanceof Date)) throw new TypeError(`Expected ${key} Date`);
    }
    if (options.afRelationship !== undefined && !Object.values(AFRelationship).includes(options.afRelationship)) throw new TypeError('Invalid AFRelationship');
    let bytes = input;
    if (typeof bytes === 'string') {
      const text = bytes.trim();
      const prefix = text.substring(0, 100).match(/^(data)?:?([\w/+]+)?;?(charset=[\w-]+|base64)?.*,/i);
      bytes = Buffer.from(prefix ? text.substring(prefix[0].length) : text, 'base64');
    } else if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
    if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected attachment bytes, ArrayBuffer or base64');
    this.#attachments.push({ bytes, name, options, embedded: false });
  }
  addJavaScript(name, script) {
    if (typeof name !== 'string' || typeof script !== 'string') throw new TypeError('Expected JavaScript name and source strings');
    this.#scripts.push({ name, script, embedded: false });
  }
  _flushAssets() {
    for (let index = 0, count = this.#attachments.length; index < count; index++) {
      const file = this.#attachments[index];
      if (file.embedded) continue;
      const { mimeType, description, creationDate, modificationDate, afRelationship } = file.options;
      this._native.attachFile(file.bytes, file.name, Buffer.from(operators.PDFString.of(file.name).asBytes()), {
        mimeType: mimeType == null ? null : Buffer.from(operators.PDFName.of(mimeType).asBytes()), description,
        creationDate: creationDate ? operators.PDFString.fromDate(creationDate).asString() : null,
        modificationDate: modificationDate ? operators.PDFString.fromDate(modificationDate).asString() : null,
        afRelationship,
      });
      file.embedded = true;
    }
    for (let index = 0, count = this.#scripts.length; index < count; index++) {
      const script = this.#scripts[index];
      if (script.embedded) continue;
      this._native.addDocumentJavaScript(script.name, script.script);
      script.embedded = true;
    }
  }
  async flush() { await this._flushFonts(); this._native.flush(); this._flushAssets(); }
  embedStandardFont(name, customName) {
    if (customName !== undefined && typeof customName !== 'string') throw new TypeError('Expected custom font name');
    const id = fontNames.indexOf(name);
    if (id < 0) throw new Error(`Unknown standard font: ${name}`);
    return new PDFFont(this, name, this._native.embedStandardFont(id, customName || name), id);
  }
  setTitle(value, options = {}) {
    options ??= {};
    this._native.setMetadata(0, value);
    if (options.showInWindowTitleBar) this._native.displayDocumentTitle();
  }
  getTitle() { return this._native.getMetadata(0) ?? undefined; }
  setAuthor(value) { this._native.setMetadata(1, value); }
  getAuthor() { return this._native.getMetadata(1) ?? undefined; }
  setSubject(value) { this._native.setMetadata(2, value); }
  getSubject() { return this._native.getMetadata(2) ?? undefined; }
  setKeywords(value) {
    if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new TypeError('Expected string[]');
    this._native.setMetadata(3, value.join(' '));
  }
  getKeywords() { return this._native.getMetadata(3) ?? undefined; }
  setCreator(value) { this._native.setMetadata(4, value); }
  getCreator() { return this._native.getMetadata(4) ?? undefined; }
  setProducer(value) { this._native.setMetadata(5, value); }
  getProducer() { return this._native.getMetadata(5) ?? undefined; }
  setCreationDate(date) { this._native.setMetadata(6, operators.PDFString.fromDate(date).asString()); }
  getCreationDate() {
    const value = this._native.getMetadata(6);
    return value == null ? undefined : operators.PDFHexString.fromText(value).decodeDate();
  }
  setModificationDate(date) { this._native.setMetadata(7, operators.PDFString.fromDate(date).asString()); }
  getModificationDate() {
    const value = this._native.getMetadata(7);
    return value == null ? undefined : operators.PDFHexString.fromText(value).decodeDate();
  }
  setLanguage(value) {
    if (typeof value !== 'string') throw new TypeError('Expected language string');
    this._native.setLanguage(Buffer.from(operators.PDFString.of(value).asBytes()));
  }
  async save(options = {}) {
    if (options.updateFieldAppearances !== undefined && typeof options.updateFieldAppearances !== 'boolean') throw new TypeError('Expected updateFieldAppearances boolean');
    // objectsPerTick only sets how often pdf-lib's writer yields; native
    // serialization is synchronous.
    if (options.objectsPerTick !== undefined) assertPrimitive(options.objectsPerTick, 'objectsPerTick', 'number');
    if (this.getPageCount() === 0 && options.addDefaultPage !== false) this.addPage();
    if (options.updateFieldAppearances !== false) this.#form?.updateFieldAppearances();
    await this.flush();
    this.context._flushToNative();
    // As pdf-lib: by default objects are packed into object streams with a
    // cross-reference stream, and the page content drawn here is
    // Flate-compressed. `useObjectStreams: false` writes classic tables;
    // `compress: false` (a bm-pdf option) leaves drawn content uncompressed:
    // faster saves, larger files.
    const format = options.useObjectStreams === false ? 1 : 2;
    if (options.compress !== undefined && typeof options.compress !== 'boolean') throw new TypeError('Expected compress boolean');
    const compress = options.compress ?? true;
    const bytes = compress ? this._native.saveWith(format, 50, true)
      : format === 2 ? this._native.saveObjectStreams(50)
        : format === 1 ? this._native.saveClassic() : this._native.save();
    await settleNativeMemory(bytes.length);
    return bytes;
  }
  async saveAsBase64(options = {}) {
    const { dataUri = false, ...saveOptions } = options;
    const base64 = Buffer.from(await this.save(saveOptions)).toString('base64');
    return dataUri ? `data:application/pdf;base64,${base64}` : base64;
  }
}

// Native documents and saved buffers are released by finalizers, which the
// runtime runs from its event loop. pdf-lib yields to the event loop while
// parsing and writing; native load and save do not, so a loop that only
// awaits them would hold every buffer until it ends, filling fresh memory
// that is not in cache. After every MiB of input or output, yield once; the
// native addon recycles blocks below 8 MiB itself (src/warm_pool.zig), so
// there every 4 MiB.
// The document whose native object the next PDFDocument constructor takes
// (set by load just before constructing).
let adoptedNative;

// PDFString.fromDate(new Date()).asString(): `D:YYYYMMDDHHmmSSZ` in UTC.
function pdfDateNow() {
  const date = new Date();
  const iso = date.toISOString();
  if (iso.length !== 24) return operators.PDFString.fromDate(date).asString();
  return `D:${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
}

const settleThreshold = (wasmMemory ? 1 : 4) * 1024 * 1024;
let unsettledBytes = 0;
async function settleNativeMemory(bytes) {
  unsettledBytes += bytes;
  if (unsettledBytes < settleThreshold) return;
  unsettledBytes = 0;
  await new Promise(resolve => (typeof setImmediate === 'function' ? setImmediate : setTimeout)(resolve));
}

function setFillingColor(color) {
  const components = colorToComponents(color);
  return color.type === 'Grayscale' ? operators.setFillingGrayscaleColor(...components) : color.type === 'CMYK' ? operators.setFillingCmykColor(...components) : operators.setFillingRgbColor(...components);
}
function setStrokingColor(color) {
  const components = colorToComponents(color);
  return color.type === 'Grayscale' ? operators.setStrokingGrayscaleColor(...components) : color.type === 'CMYK' ? operators.setStrokingCmykColor(...components) : operators.setStrokingRgbColor(...components);
}

// The browser build must load its WebAssembly engine with init() first. In
// Node.js the engine is ready when this module loads, so init() resolves at
// once: code calling it runs unchanged in both.
async function init() { return module.exports; }
// Kept for code written against earlier versions, whose browser build loaded
// the low-level API separately: it is now always available, so this only
// resolves.
async function loadLowLevel() { return module.exports; }

module.exports = { init, loadLowLevel, ...operators, ...collections, ...streamObjects, ...documentStructures, ...writerStreams, ...writers, ...errors, ...enums, ...cacheObjects, ...contextObjects, ...streamDecoders, ...forms, ...viewerPreferences, ...textUtils, layoutSinglelineText, layoutMultilineText, layoutCombedText, CombedTextLayoutError, PDFDocument, PDFPage, PDFFont, PDFImage, PDFEmbeddedPage, StandardFonts, StandardFontValues: Object.values(StandardFonts), RotationTypes, AFRelationship, PageSizes, rgb, grayscale, cmyk, ColorTypes, BlendMode, LineCapStyle, colorToComponents, componentsToColor, setFillingColor, setStrokingColor, degrees, radians };

// Node's ESM loader finds a CommonJS module's named exports by scanning its
// source, and does not see through the spreads above: without this,
// `import { PDFName } from 'bm-pdf'` fails although the types declare it.
// This assignment never runs; it only lists the names for the scanner.
// The low-level names below are left out: listing them would make every ESM
// import load lowlevel/ at once. test/esm-exports.test.cjs keeps it in sync.
0 && (module.exports = {
  AFRelationship, AcroButtonFlags, AcroChoiceFlags, AcroFieldFlags, AcroTextFlags, AnnotationFlags,
  BlendMode, Cache, CharCodes, ColorTypes, CombedTextLayoutError, CorruptPageTreeError, Duplex,
  EncryptedPDFError, ExceededMaxLengthError, FieldAlreadyExistsError, FieldExistsAsNonTerminalError,
  FontkitNotRegisteredError, ForeignPageError, ImageAlignment, IndexOutOfBoundsError,
  InvalidAcroFieldValueError, InvalidFieldNamePartError, InvalidMaxLengthError, InvalidPDFDateStringError,
  InvalidTargetIndexError, LineCapStyle, LineJoinStyle, MethodNotImplementedError, MissingCatalogError,
  MissingDAEntryError, MissingKeywordError, MissingOnValueCheckError, MissingPDFHeaderError,
  MissingPageContentsEmbeddingError, MissingTfOperatorError, MultiSelectValueError, NextByteAssertionError,
  NoSuchFieldError, NonFullScreenPageMode, NumberParsingError, PDFArray, PDFArrayIsNotRectangleError,
  PDFBool, PDFButton, PDFCheckBox, PDFContentStream, PDFContext, PDFCrossRefSection, PDFCrossRefStream,
  PDFDict, PDFDocument, PDFDropdown, PDFEmbeddedPage, PDFField, PDFFlateStream, PDFFont, PDFForm, PDFHeader,
  PDFHexString, PDFImage, PDFInvalidObject, PDFInvalidObjectParsingError, PDFName, PDFNull, PDFNumber,
  PDFObject, PDFObjectParsingError, PDFObjectStream, PDFOperator, PDFOperatorNames, PDFOptionList, PDFPage,
  PDFParsingError, PDFRadioGroup, PDFRawStream, PDFRef, PDFSignature, PDFStream, PDFStreamParsingError,
  PDFStreamWriter, PDFString, PDFTextField, PDFTrailer, PDFTrailerDict, PDFWriter,
  PageEmbeddingMismatchedContextError, PageSizes, ParseSpeeds, PrintScaling, PrivateConstructorError,
  ReadingDirection, RemovePageFromEmptyDocumentError, ReparseError, RichTextFieldReadError, RotationTypes,
  StalledParserError, StandardFontValues, StandardFonts, TextAlignment, TextRenderingMode,
  UnbalancedParenthesisError, UnexpectedFieldTypeError, UnexpectedObjectTypeError,
  UnrecognizedStreamTypeError, UnsupportedEncodingError, ViewerPreferences, appendBezierCurve,
  appendQuadraticCurve, asNumber, asPDFName, asPDFNumber, beginMarkedContent, beginText, charAtIndex,
  charSplit, cleanText, clip, clipEvenOdd, closePath, cmyk, colorToComponents, componentsToColor,
  concatTransformationMatrix, decodePDFRawStream, degrees, drawObject, endMarkedContent, endPath, endText,
  escapedNewlineChars, fill, fillAndStroke, grayscale, init, isNewlineChar, layoutCombedText,
  layoutMultilineText, layoutSinglelineText, lineSplit, lineTo, loadLowLevel, mergeLines, moveText, moveTo,
  newlineChars, nextLine, popGraphicsState, pushGraphicsState, radians, rectangle, restoreDashPattern, rgb,
  rotateAndSkewTextDegreesAndTranslate, rotateAndSkewTextRadiansAndTranslate, rotateDegrees, rotateRadians,
  scale, setCharacterSpacing, setCharacterSqueeze, setDashPattern, setFillingCmykColor, setFillingColor,
  setFillingGrayscaleColor, setFillingRgbColor, setFontAndSize, setGraphicsState, setLineCap, setLineHeight,
  setLineJoin, setLineWidth, setStrokingCmykColor, setStrokingColor, setStrokingGrayscaleColor,
  setStrokingRgbColor, setTextMatrix, setTextRenderingMode, setTextRise, setWordSpacing, showText,
  skewDegrees, skewRadians, square, stroke, translate
});

// pdf-lib's low-level API (parsers, decode streams, embedders, page tree
// nodes, AcroForm fields, drawing operations, utilities), implemented in
// lowlevel/ and loaded on first use.
for (const name of require('./lowlevel/names.js')) {
  if (name in module.exports) continue;
  Object.defineProperty(module.exports, name, {
    enumerable: true,
    configurable: true,
    get() {
      const value = require('./lowlevel/index.js')[name];
      Object.defineProperty(module.exports, name, { value, enumerable: true, writable: true, configurable: true });
      return value;
    },
    set(value) { Object.defineProperty(module.exports, name, { value, enumerable: true, writable: true, configurable: true }); },
  });
}
