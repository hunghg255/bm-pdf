'use strict';
// pdf-lib's annotation dictionaries (PDFAnnotation, PDFWidgetAnnotation and
// their /MK and /BS helpers), written for bm-pdf.

const { PDFName, PDFNumber, PDFRef, PDFString, PDFHexString } = require('../core/primitives.js');
const { PDFArray, PDFDict } = require('../core/collections.js');
const { PDFStream } = require('../core/streams.js');

const name = PDFName.of;
const isText = value => value instanceof PDFString || value instanceof PDFHexString;

// Shared by fields and widgets: the /F or /Ff bit set behind get/setFlags.
const flagMethods = {
  hasFlag(flag) { return (this.getFlags() & flag) !== 0; },
  setFlag(flag) { this.setFlags(this.getFlags() | flag); },
  clearFlag(flag) { this.setFlags(this.getFlags() & ~flag); },
  setFlagTo(flag, enable) {
    if (enable) this.setFlag(flag);
    else this.clearFlag(flag);
  },
};

class PDFAnnotation {
  static fromDict(dict) { return new PDFAnnotation(dict); }

  constructor(dict) { this.dict = dict; }

  Rect() { return this.dict.lookup(name('Rect'), PDFArray); }
  AP() { return this.dict.lookupMaybe(name('AP'), PDFDict); }
  F() { return this.dict.context.lookupMaybe(this.dict.lookup(name('F')), PDFNumber); }

  getRectangle() { return this.Rect()?.asRectangle() ?? { x: 0, y: 0, width: 0, height: 0 }; }

  setRectangle({ x, y, width, height }) { this.dict.set(name('Rect'), this.dict.context.obj([x, y, x + width, y + height])); }

  getAppearanceState() {
    const state = this.dict.lookup(name('AS'));
    return state instanceof PDFName ? state : undefined;
  }

  setAppearanceState(state) { this.dict.set(name('AS'), state); }
  setAppearances(appearances) { this.dict.set(name('AP'), appearances); }

  ensureAP() {
    let appearances = this.AP();
    if (!appearances) {
      appearances = this.dict.context.obj({});
      this.dict.set(name('AP'), appearances);
    }
    return appearances;
  }

  getNormalAppearance() {
    const normal = this.ensureAP().get(name('N'));
    if (normal instanceof PDFRef || normal instanceof PDFDict) return normal;
    throw new Error(`Unexpected N type: ${normal?.constructor.name}`);
  }

  setNormalAppearance(appearance) { this.ensureAP().set(name('N'), appearance); }
  setRolloverAppearance(appearance) { this.ensureAP().set(name('R'), appearance); }
  setDownAppearance(appearance) { this.ensureAP().set(name('D'), appearance); }
  removeRolloverAppearance() { this.AP()?.delete(name('R')); }
  removeDownAppearance() { this.AP()?.delete(name('D')); }

  getAppearances() {
    const appearances = this.AP();
    if (!appearances) return undefined;
    return {
      normal: appearances.lookup(name('N'), PDFDict, PDFStream),
      rollover: appearances.lookupMaybe(name('R'), PDFDict, PDFStream),
      down: appearances.lookupMaybe(name('D'), PDFDict, PDFStream),
    };
  }

  getFlags() { return this.F()?.asNumber() ?? 0; }
  setFlags(flags) { this.dict.set(name('F'), PDFNumber.of(flags)); }
}
Object.assign(PDFAnnotation.prototype, flagMethods);

function numbersOf(array) {
  if (!array) return undefined;
  const numbers = [];
  for (let index = 0; index < array.size(); index++) {
    const value = array.get(index);
    if (value instanceof PDFNumber) numbers.push(value.asNumber());
  }
  return numbers;
}

// A widget's appearance characteristics dictionary (/MK).
class AppearanceCharacteristics {
  static fromDict(dict) { return new AppearanceCharacteristics(dict); }

  constructor(dict) { this.dict = dict; }

  entry(key, ...types) {
    const value = this.dict.lookup(name(key));
    return types.some(type => value instanceof type) ? value : undefined;
  }

  R() { return this.entry('R', PDFNumber); }
  BC() { return this.entry('BC', PDFArray); }
  BG() { return this.entry('BG', PDFArray); }
  CA() { return this.entry('CA', PDFHexString, PDFString); }
  RC() { return this.entry('RC', PDFHexString, PDFString); }
  AC() { return this.entry('AC', PDFHexString, PDFString); }

  getRotation() { return this.R()?.asNumber(); }
  getBorderColor() { return numbersOf(this.BC()); }
  getBackgroundColor() { return numbersOf(this.BG()); }
  getCaptions() { return { normal: this.CA()?.decodeText(), rollover: this.RC()?.decodeText(), down: this.AC()?.decodeText() }; }

  setRotation(rotation) { this.dict.set(name('R'), this.dict.context.obj(rotation)); }
  setBorderColor(color) { this.dict.set(name('BC'), this.dict.context.obj(color)); }
  setBackgroundColor(color) { this.dict.set(name('BG'), this.dict.context.obj(color)); }

  setCaptions(captions) {
    this.dict.set(name('CA'), PDFHexString.fromText(captions.normal));
    for (const [key, text] of [['RC', captions.rollover], ['AC', captions.down]]) {
      if (text) this.dict.set(name(key), PDFHexString.fromText(text));
      else this.dict.delete(name(key));
    }
  }
}

// A widget's border style dictionary (/BS).
class BorderStyle {
  static fromDict(dict) { return new BorderStyle(dict); }
  constructor(dict) { this.dict = dict; }
  W() {
    const width = this.dict.lookup(name('W'));
    return width instanceof PDFNumber ? width : undefined;
  }
  getWidth() { return this.W()?.asNumber() ?? 1; }
  setWidth(width) { this.dict.set(name('W'), this.dict.context.obj(width)); }
}

class PDFWidgetAnnotation extends PDFAnnotation {
  static fromDict(dict) { return new PDFWidgetAnnotation(dict); }

  static create(context, parent) {
    return new PDFWidgetAnnotation(context.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [0, 0, 0, 0], Parent: parent }));
  }

  MK() {
    const value = this.dict.lookup(name('MK'));
    return value instanceof PDFDict ? value : undefined;
  }

  BS() {
    const value = this.dict.lookup(name('BS'));
    return value instanceof PDFDict ? value : undefined;
  }

  DA() {
    const value = this.dict.lookup(name('DA'));
    return isText(value) ? value : undefined;
  }

  P() {
    const page = this.dict.get(name('P'));
    return page instanceof PDFRef ? page : undefined;
  }

  setP(page) { this.dict.set(name('P'), page); }
  setDefaultAppearance(appearance) { this.dict.set(name('DA'), PDFString.of(appearance)); }

  getDefaultAppearance() {
    const appearance = this.DA();
    return appearance instanceof PDFHexString ? appearance.decodeText() : appearance?.asString();
  }

  getAppearanceCharacteristics() {
    const dict = this.MK();
    return dict ? AppearanceCharacteristics.fromDict(dict) : undefined;
  }

  getOrCreateAppearanceCharacteristics() {
    const existing = this.getAppearanceCharacteristics();
    if (existing) return existing;
    const created = AppearanceCharacteristics.fromDict(this.dict.context.obj({}));
    this.dict.set(name('MK'), created.dict);
    return created;
  }

  getBorderStyle() {
    const dict = this.BS();
    return dict ? BorderStyle.fromDict(dict) : undefined;
  }

  getOrCreateBorderStyle() {
    const existing = this.getBorderStyle();
    if (existing) return existing;
    const created = BorderStyle.fromDict(this.dict.context.obj({}));
    this.dict.set(name('BS'), created.dict);
    return created;
  }

  // The first state name of the normal appearance other than /Off.
  getOnValue() {
    const normal = this.getAppearances()?.normal;
    if (normal instanceof PDFDict) {
      for (const key of normal.keys()) if (key !== name('Off')) return key;
    }
    return undefined;
  }
}

module.exports = { PDFAnnotation, PDFWidgetAnnotation, AppearanceCharacteristics, BorderStyle, flagMethods };
