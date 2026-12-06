'use strict';

const NonFullScreenPageMode = Object.freeze({ UseNone: 'UseNone', UseOutlines: 'UseOutlines', UseThumbs: 'UseThumbs', UseOC: 'UseOC' });
const ReadingDirection = Object.freeze({ L2R: 'L2R', R2L: 'R2L' });
const PrintScaling = Object.freeze({ None: 'None', AppDefault: 'AppDefault' });
const Duplex = Object.freeze({ Simplex: 'Simplex', DuplexFlipShortEdge: 'DuplexFlipShortEdge', DuplexFlipLongEdge: 'DuplexFlipLongEdge' });
const definitions = [
  ['HideToolbar', 'flag', false], ['HideMenubar', 'flag', false],
  ['HideWindowUI', 'flag', false], ['FitWindow', 'flag', false],
  ['CenterWindow', 'flag', false], ['DisplayDocTitle', 'flag', false],
  ['PickTrayByPDFSize', 'flag', undefined],
  ['NonFullScreenPageMode', 'name', 'UseNone', NonFullScreenPageMode],
  ['ReadingDirection', 'name', 'L2R', ReadingDirection],
  ['PrintScaling', 'name', 'AppDefault', PrintScaling],
  ['Duplex', 'name', undefined, Duplex],
];
const documents = new WeakMap();

class ViewerPreferences {
  constructor(document) { documents.set(this, document); }
  getNumCopies() { return documents.get(this)._native.getViewerPreference(11).number ?? 1; }
  setNumCopies(value) {
    if (!Number.isInteger(value) || value < 1 || !Number.isFinite(value)) throw new TypeError('Expected a positive integer number of copies');
    documents.get(this)._native.setViewerPreference(11, { number: value });
  }
  getPrintPageRange() {
    const values = documents.get(this)._native.getViewerPreference(12).ranges ?? [];
    return Array.from({ length: values.length / 2 }, (_, index) => ({ start: values[index * 2], end: values[index * 2 + 1] }));
  }
  setPrintPageRange(value) {
    const ranges = (Array.isArray(value) ? value : [value]).flatMap(range => [range.start, range.end]);
    if (ranges.some(number => typeof number !== 'number' || !Number.isFinite(number))) throw new TypeError('Expected finite print range numbers');
    documents.get(this)._native.setViewerPreference(12, { ranges });
  }
}

for (const [field, [method, key, fallback, enumeration]] of definitions.entries()) {
  ViewerPreferences.prototype[`get${method}`] = function () {
    const value = documents.get(this)._native.getViewerPreference(field)[key];
    return (enumeration && !Object.values(enumeration).includes(value)) ? fallback : value ?? fallback;
  };
  ViewerPreferences.prototype[`set${method}`] = function (value) {
    if (enumeration ? !Object.values(enumeration).includes(value) : typeof value !== 'boolean') throw new TypeError(`Invalid ${method} value`);
    documents.get(this)._native.setViewerPreference(field, { [key]: value });
  };
}

class DocumentCatalog {
  constructor(document) { documents.set(this, document); }
  getViewerPreferences() {
    const document = documents.get(this);
    return document._native.hasViewerPreferences() ? new ViewerPreferences(document) : undefined;
  }
  getOrCreateViewerPreferences() {
    const document = documents.get(this);
    document._native.ensureViewerPreferences();
    return new ViewerPreferences(document);
  }
}

module.exports = { DocumentCatalog, ViewerPreferences, NonFullScreenPageMode, ReadingDirection, PrintScaling, Duplex };
