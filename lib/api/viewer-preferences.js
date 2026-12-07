'use strict';
// pdf-lib's ViewerPreferences: a view of a catalog's /ViewerPreferences
// dictionary (catalog.getViewerPreferences / getOrCreateViewerPreferences).

const { PDFName, PDFNumber, PDFBool } = require('../core/primitives');
const { PDFArray } = require('../core/collections');
const { assertIsOneOf, assertEachIs, assertRange, assertInteger } = require('../lowlevel/utils');

const NonFullScreenPageMode = Object.freeze({ UseNone: 'UseNone', UseOutlines: 'UseOutlines', UseThumbs: 'UseThumbs', UseOC: 'UseOC' });
const ReadingDirection = Object.freeze({ L2R: 'L2R', R2L: 'R2L' });
const PrintScaling = Object.freeze({ None: 'None', AppDefault: 'AppDefault' });
const Duplex = Object.freeze({ Simplex: 'Simplex', DuplexFlipShortEdge: 'DuplexFlipShortEdge', DuplexFlipLongEdge: 'DuplexFlipLongEdge' });

const name = PDFName.of;

class ViewerPreferences {
  static fromDict(dict) { return new ViewerPreferences(dict); }
  static create(context) { return new ViewerPreferences(context.obj({})); }

  constructor(dict) { this.dict = dict; }

  lookupBool(key) {
    const value = this.dict.lookup(name(key));
    return value instanceof PDFBool ? value : undefined;
  }

  lookupName(key) {
    const value = this.dict.lookup(name(key));
    return value instanceof PDFName ? value : undefined;
  }

  PrintPageRange() {
    const value = this.dict.lookup(name('PrintPageRange'));
    return value instanceof PDFArray ? value : undefined;
  }

  NumCopies() {
    const value = this.dict.lookup(name('NumCopies'));
    return value instanceof PDFNumber ? value : undefined;
  }

  getPickTrayByPDFSize() { return this.PickTrayByPDFSize()?.asBoolean(); }

  getPrintPageRange() {
    const ranges = this.PrintPageRange();
    if (!ranges) return [];
    const result = [];
    for (let index = 0; index < ranges.size(); index += 2) {
      result.push({ start: ranges.lookup(index, PDFNumber).asNumber(), end: ranges.lookup(index + 1, PDFNumber).asNumber() });
    }
    return result;
  }

  getNumCopies() { return this.NumCopies()?.asNumber() ?? 1; }

  setPickTrayByPDFSize(value) { this.dict.set(name('PickTrayByPDFSize'), this.dict.context.obj(value)); }

  setPrintPageRange(printPageRange) {
    const ranges = Array.isArray(printPageRange) ? printPageRange : [printPageRange];
    const flat = ranges.flatMap(range => [range.start, range.end]);
    assertEachIs(flat, 'printPageRange', ['number']);
    this.dict.set(name('PrintPageRange'), this.dict.context.obj(flat));
  }

  setNumCopies(numCopies) {
    assertRange(numCopies, 'numCopies', 1, Number.MAX_VALUE);
    assertInteger(numCopies, 'numCopies');
    this.dict.set(name('NumCopies'), this.dict.context.obj(numCopies));
  }
}

// Boolean entries: Key(), getKey() (false when absent) and setKey(value).
for (const key of ['HideToolbar', 'HideMenubar', 'HideWindowUI', 'FitWindow', 'CenterWindow', 'DisplayDocTitle', 'PickTrayByPDFSize']) {
  ViewerPreferences.prototype[key] = function () { return this.lookupBool(key); };
  if (key === 'PickTrayByPDFSize') continue;
  ViewerPreferences.prototype[`get${key}`] = function () { return this[key]()?.asBoolean() ?? false; };
  ViewerPreferences.prototype[`set${key}`] = function (value) { this.dict.set(name(key), this.dict.context.obj(value)); };
}

// Name entries: Key(), getX() (a member of the enum, or its default) and
// setX(value), which accepts members of the enum only.
for (const [key, method, enumeration, fallback, argument] of [
  ['NonFullScreenPageMode', 'NonFullScreenPageMode', NonFullScreenPageMode, 'UseNone', 'nonFullScreenPageMode'],
  ['Direction', 'ReadingDirection', ReadingDirection, 'L2R', 'readingDirection'],
  ['PrintScaling', 'PrintScaling', PrintScaling, 'AppDefault', 'printScaling'],
  ['Duplex', 'Duplex', Duplex, undefined, 'duplex'],
]) {
  ViewerPreferences.prototype[key] = function () { return this.lookupName(key); };
  ViewerPreferences.prototype[`get${method}`] = function () {
    const text = this[key]()?.decodeText();
    return (text !== undefined && Object.hasOwn(enumeration, text) ? enumeration[text] : undefined) ?? fallback;
  };
  ViewerPreferences.prototype[`set${method}`] = function (value) {
    assertIsOneOf(value, argument, enumeration);
    this.dict.set(name(key), name(value));
  };
}

module.exports = { ViewerPreferences, NonFullScreenPageMode, ReadingDirection, PrintScaling, Duplex };
