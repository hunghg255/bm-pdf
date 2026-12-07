'use strict';

const binding = require('../native/binding');

class MethodNotImplementedError extends Error {
  constructor(className, methodName) { super(`Method ${className}.${methodName}() not implemented`); }
}

class PDFObject {
  clone(context) { throw new MethodNotImplementedError(this.constructor.name, 'clone'); }
  toString() { throw new MethodNotImplementedError(this.constructor.name, 'toString'); }
  sizeInBytes() { throw new MethodNotImplementedError(this.constructor.name, 'sizeInBytes'); }
  copyBytesInto(buffer, offset) { throw new MethodNotImplementedError(this.constructor.name, 'copyBytesInto'); }
}

class PrivateConstructorError extends Error {
  constructor(className) { super(`Cannot construct ${className} - it has a private constructor`); }
}

const privateConstructor = {};
const references = new Map();
// Generation-0 references by object number: the same objects, found
// without building their tag.
const zeroReferences = new Map();
const copyCharacters = (text, buffer, offset) => {
  for (let index = 0; index < text.length; index++) buffer[offset++] = text.charCodeAt(index);
  return text.length;
};

class PDFBool extends PDFObject {
  constructor(enforcer, value) {
    super();
    if (enforcer !== privateConstructor) throw new PrivateConstructorError('PDFBool');
    this.value = value;
  }
  asBoolean() { return this.value; }
  clone() { return this; }
  toString() { return String(this.value); }
  sizeInBytes() { return this.value ? 4 : 5; }
  copyBytesInto(buffer, offset) { return copyCharacters(this.value ? 'true' : 'false', buffer, offset); }
}
PDFBool.True = new PDFBool(privateConstructor, true);
PDFBool.False = new PDFBool(privateConstructor, false);

const PDFNull = new (class PDFNull extends PDFObject {
  asNull() { return null; }
  clone() { return this; }
  toString() { return 'null'; }
  sizeInBytes() { return 4; }
  copyBytesInto(buffer, offset) { return copyCharacters('null', buffer, offset); }
})();

class PDFRef extends PDFObject {
  constructor(enforcer, objectNumber, generationNumber) {
    super();
    if (enforcer !== privateConstructor) throw new PrivateConstructorError('PDFRef');
    this.objectNumber = objectNumber;
    this.generationNumber = generationNumber;
    this.tag = `${objectNumber} ${generationNumber} R`;
  }
  static of(objectNumber, generationNumber = 0) {
    if (generationNumber === 0) {
      const known = zeroReferences.get(objectNumber);
      if (known !== undefined) return known;
    }
    const tag = `${objectNumber} ${generationNumber} R`;
    if (!references.has(tag)) references.set(tag, new PDFRef(privateConstructor, objectNumber, generationNumber));
    const reference = references.get(tag);
    if (generationNumber === 0 && typeof objectNumber === 'number') zeroReferences.set(objectNumber, reference);
    return reference;
  }
  clone() { return this; }
  toString() { return this.tag; }
  sizeInBytes() { return this.tag.length; }
  copyBytesInto(buffer, offset) { return copyCharacters(this.tag, buffer, offset); }
}

class PDFInvalidObject extends PDFObject {
  constructor(data) { super(); this.data = data; }
  static of(data) { return new PDFInvalidObject(data); }
  clone() { return PDFInvalidObject.of(this.data.slice()); }
  toString() { return `PDFInvalidObject(${this.data.length} bytes)`; }
  sizeInBytes() { return this.data.length; }
  copyBytesInto(buffer, offset) {
    const length = this.data.length;
    for (let index = 0; index < length; index++) buffer[offset++] = this.data[index];
    return length;
  }
}

function hugeNumberText(value) {
  const exponent = parseInt(value.toString().split('+')[1], 10) - 20;
  return (value / Math.pow(10, exponent)).toString() + '0'.repeat(exponent);
}

class PDFNumber extends PDFObject {
  #value;
  #text;
  constructor(value) {
    super();
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError('Expected a finite PDF number');
    this.#value = value;
    // From 1e-6 up, below 1e21, JavaScript writes no exponent and pdf-lib
    // writes numbers as JavaScript does. From 1e21 up pdf-lib rescales
    // lossily; match it. Below 1e-6 the engine writes the exact decimal
    // (pdf-lib's rewrite is lossy there, and broken for subnormals).
    const magnitude = Math.abs(value);
    this.#text = magnitude >= 1e21 ? hugeNumberText(value) : Number.isInteger(value) || magnitude >= 1e-6 ? String(value) : binding.formatPdfNumber(value);
    // pdf-lib's fields, so deep equality distinguishes values as it does there.
    this.numberValue = value;
    this.stringValue = this.#text;
  }
  static of(value) { return new PDFNumber(value); }
  asNumber() { return this.#value; }
  value() { return this.#value; }
  clone() { return PDFNumber.of(this.#value); }
  toString() { return this.#text; }
  sizeInBytes() { return this.#text.length; }
  copyBytesInto(buffer, offset) { return copyCharacters(this.#text, buffer, offset); }
}

const names = new Map();
class PDFName extends PDFObject {
  #text;
  constructor(enforcer, value) {
    if (enforcer !== privateConstructor) throw new PrivateConstructorError('PDFName');
    super();
    this.#text = binding.formatPdfName(Array.from({ length: value.length }, (_, index) => value.charCodeAt(index)));
    this.encodedName = this.#text;
  }
  static of(value) {
    if (typeof value !== 'string') throw new TypeError('Expected a PDF name string');
    // Most names have no #xx escapes: looked up as they are.
    const decoded = value.includes('#') ? value.replace(/#([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))) : value;
    let name = names.get(decoded);
    if (name === undefined) { name = new PDFName(privateConstructor, decoded); names.set(decoded, name); }
    return name;
  }
  asBytes() {
    const decoded = this.#text.slice(1).replace(/#([0-9a-fA-F]{1,2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    return Uint8Array.from(decoded, character => character.charCodeAt(0));
  }
  decodeText() { return Buffer.from(this.asBytes()).toString('latin1'); }
  asString() { return this.#text; }
  value() { return this.#text; }
  clone() { return this; }
  toString() { return this.#text; }
  sizeInBytes() { return this.#text.length; }
  copyBytesInto(buffer, offset) { return copyCharacters(this.#text, buffer, offset); }
}
for (const name of ['Length', 'FlateDecode', 'Resources', 'Font', 'XObject', 'ExtGState', 'Contents', 'Type', 'Parent', 'MediaBox', 'Page', 'Annots', 'TrimBox', 'ArtBox', 'BleedBox', 'CropBox', 'Rotate', 'Title', 'Author', 'Subject', 'Creator', 'Keywords', 'Producer', 'CreationDate', 'ModDate']) PDFName[name] = PDFName.of(name);

class PDFHexString extends PDFObject {
  #value;
  constructor(value) {
    super();
    if (typeof value !== 'string') throw new TypeError('Expected hexadecimal PDF string data');
    this.#value = value;
    this.value = value;
  }
  static of(value) { return new PDFHexString(value); }
  static fromText(value) { return PDFHexString.of(binding.formatPdfText(value)); }
  asString() { return this.#value; }
  asBytes() {
    const text = this.#value + (this.#value.length % 2 ? '0' : '');
    return Uint8Array.from({ length: text.length / 2 }, (_, index) => parseInt(text.substring(index * 2, index * 2 + 2), 16));
  }
  decodeText() { return binding.decodePdfText(Buffer.from(this.asBytes())); }
  decodeDate() { return decodeDate(this.decodeText()); }
  clone() { return PDFHexString.of(this.#value); }
  toString() { return `<${this.#value}>`; }
  sizeInBytes() { return this.#value.length + 2; }
  copyBytesInto(buffer, offset) { return copyCharacters(`<${this.#value}>`, buffer, offset); }
}

class PDFString extends PDFObject {
  #value;
  constructor(value) {
    super();
    if (typeof value !== 'string') throw new TypeError('Expected a PDF string');
    this.#value = value;
    this.value = value;
  }
  static of(value) { return new PDFString(value); }
  static fromDate(date) {
    if (!(date instanceof Date)) throw new TypeError('Expected a Date');
    const fields = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()];
    return PDFString.of(`D:${fields.map((value, index) => String(value).padStart(index === 0 ? 4 : 2, '0')).join('')}Z`);
  }
  asString() { return this.#value; }
  asBytes() { return Uint8Array.from(binding.decodePdfLiteral(Buffer.from(this.toString(), 'latin1'))); }
  decodeText() { return binding.decodePdfText(Buffer.from(this.asBytes())); }
  decodeDate() { return decodeDate(this.decodeText()); }
  clone() { return PDFString.of(this.#value); }
  toString() { return `(${this.#value})`; }
  sizeInBytes() { return this.#value.length + 2; }
  copyBytesInto(buffer, offset) { return copyCharacters(`(${this.#value})`, buffer, offset); }
}

function decodeDate(text) {
  const match = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Z+-])?(\d{2})?'?(\d{2})?'?$/.exec(text);
  if (!match) throw new Error(`Invalid PDF date: ${text}`);
  const zone = !match[7] || match[7] === 'Z' ? 'Z' : `${match[7]}${match[8] ?? '00'}:${match[9] ?? '00'}`;
  return new Date(`${match[1]}-${match[2] ?? '01'}-${match[3] ?? '01'}T${match[4] ?? '00'}:${match[5] ?? '00'}:${match[6] ?? '00'}${zone}`);
}

class PDFOperator {
  constructor(name, args = []) {
    if (typeof name !== 'string' || !/^[A-Za-z0-9*'\"]+$/.test(name)) throw new TypeError('Expected a PDF operator name');
    if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string' && !(arg instanceof PDFObject))) throw new TypeError('Expected PDF objects or raw string operands');
    this.name = name;
    this.args = args;
  }
  static of(name, args) { return new PDFOperator(name, args); }
  clone(context) { return PDFOperator.of(this.name, this.args.map(arg => arg instanceof PDFObject ? arg.clone(context) : arg)); }
  toString() { return binding.formatPdfOperator(this.name, this.args.map(String)); }
  sizeInBytes() {
    return this.args.reduce((size, arg) => size + (arg instanceof PDFObject ? arg.sizeInBytes() : arg.length) + 1, binding.formatPdfOperator(this.name, []).length);
  }
  copyBytesInto(buffer, offset) {
    const name = binding.formatPdfOperator(this.name, []);
    const initialOffset = offset;
    for (const arg of this.args) {
      offset += arg instanceof PDFObject ? arg.copyBytesInto(buffer, offset) : copyCharacters(arg, buffer, offset);
      buffer[offset++] = 32;
    }
    offset += copyCharacters(name, buffer, offset);
    return offset - initialOffset;
  }
}

const asPDFNumber = value => value instanceof PDFNumber ? value : PDFNumber.of(value);
const asNumber = value => asPDFNumber(value).asNumber();
const asPDFName = value => value instanceof PDFName ? value : PDFName.of(value);
const api = { PDFObject, PDFBool, PDFNull, PDFRef, PDFInvalidObject, PrivateConstructorError, MethodNotImplementedError, PDFNumber, PDFName, PDFString, PDFHexString, PDFOperator, asPDFNumber, asNumber, asPDFName };
const numeric = {
  concatTransformationMatrix: ['cm', 6], setLineCap: ['J', 1], setLineJoin: ['j', 1], setLineWidth: ['w', 1],
  appendBezierCurve: ['c', 6], appendQuadraticCurve: ['v', 4], moveTo: ['m', 2], lineTo: ['l', 2], rectangle: ['re', 4], moveText: ['Td', 2],
  setCharacterSpacing: ['Tc', 1], setWordSpacing: ['Tw', 1], setCharacterSqueeze: ['Tz', 1], setLineHeight: ['TL', 1], setTextRise: ['Ts', 1], setTextRenderingMode: ['Tr', 1], setTextMatrix: ['Tm', 6],
  setFillingGrayscaleColor: ['g', 1], setStrokingGrayscaleColor: ['G', 1], setFillingRgbColor: ['rg', 3], setStrokingRgbColor: ['RG', 3], setFillingCmykColor: ['k', 4], setStrokingCmykColor: ['K', 4],
};
for (const [name, [operator, count]] of Object.entries(numeric)) api[name] = (...args) => PDFOperator.of(operator, Array.from({ length: count }, (_, index) => asPDFNumber(args[index])));
for (const [name, operator] of Object.entries({ clip: 'W', clipEvenOdd: 'W*', pushGraphicsState: 'q', popGraphicsState: 'Q', closePath: 'h', stroke: 'S', fill: 'f', fillAndStroke: 'B', endPath: 'n', nextLine: 'T*', beginText: 'BT', endText: 'ET', endMarkedContent: 'EMC' })) api[name] = () => PDFOperator.of(operator);
for (const [name, operator] of Object.entries({ setGraphicsState: 'gs', drawObject: 'Do', beginMarkedContent: 'BMC' })) api[name] = value => PDFOperator.of(operator, [asPDFName(value)]);
api.setFontAndSize = (name, size) => PDFOperator.of('Tf', [asPDFName(name), asPDFNumber(size)]);
api.showText = text => {
  if (!(text instanceof PDFHexString) && !(text instanceof PDFString)) throw new TypeError('Expected a PDF string');
  return PDFOperator.of('Tj', [text]);
};
api.setDashPattern = (values, phase) => {
  if (!Array.isArray(values)) throw new TypeError('Expected a dash array');
  return PDFOperator.of('d', [`[${values.map(asPDFNumber).join(' ')}]`, asPDFNumber(phase)]);
};
api.restoreDashPattern = () => api.setDashPattern([], 0);
api.translate = (horizontal, vertical) => api.concatTransformationMatrix(1, 0, 0, 1, horizontal, vertical);
api.scale = (horizontal, vertical) => api.concatTransformationMatrix(horizontal, 0, 0, vertical, 0, 0);
api.square = (horizontal, vertical, size) => api.rectangle(horizontal, vertical, size, size);
api.rotateRadians = angle => {
  const value = asNumber(angle);
  return api.concatTransformationMatrix(Math.cos(value), Math.sin(value), -Math.sin(value), Math.cos(value), 0, 0);
};
api.rotateDegrees = angle => api.rotateRadians(asNumber(angle) * (Math.PI / 180));
api.skewRadians = (horizontal, vertical) => api.concatTransformationMatrix(1, Math.tan(asNumber(horizontal)), Math.tan(asNumber(vertical)), 1, 0, 0);
api.skewDegrees = (horizontal, vertical) => api.skewRadians(asNumber(horizontal) * (Math.PI / 180), asNumber(vertical) * (Math.PI / 180));
api.rotateAndSkewTextRadiansAndTranslate = (rotation, horizontal, vertical, horizontalPosition, verticalPosition) => {
  const value = asNumber(rotation);
  return api.setTextMatrix(Math.cos(value), Math.sin(value) + Math.tan(asNumber(horizontal)), -Math.sin(value) + Math.tan(asNumber(vertical)), Math.cos(value), horizontalPosition, verticalPosition);
};
api.rotateAndSkewTextDegreesAndTranslate = (rotation, horizontal, vertical, horizontalPosition, verticalPosition) => api.rotateAndSkewTextRadiansAndTranslate(asNumber(rotation) * (Math.PI / 180), asNumber(horizontal) * (Math.PI / 180), asNumber(vertical) * (Math.PI / 180), horizontalPosition, verticalPosition);
function numericEnum(entries) {
  return Object.freeze(Object.fromEntries(Object.entries(entries).flatMap(([name, value]) => [[name, value], [value, name]])));
}
api.LineCapStyle = numericEnum({ Butt: 0, Round: 1, Projecting: 2 });
api.LineJoinStyle = numericEnum({ Miter: 0, Round: 1, Bevel: 2 });
api.TextRenderingMode = numericEnum({ Fill: 0, Outline: 1, FillAndOutline: 2, Invisible: 3, FillAndClip: 4, OutlineAndClip: 5, FillAndOutlineAndClip: 6, Clip: 7 });
api.PDFOperatorNames = Object.freeze({
  NonStrokingColor: 'sc', NonStrokingColorN: 'scn', NonStrokingColorRgb: 'rg', NonStrokingColorGray: 'g', NonStrokingColorCmyk: 'k', NonStrokingColorspace: 'cs',
  StrokingColor: 'SC', StrokingColorN: 'SCN', StrokingColorRgb: 'RG', StrokingColorGray: 'G', StrokingColorCmyk: 'K', StrokingColorspace: 'CS',
  BeginMarkedContentSequence: 'BDC', BeginMarkedContent: 'BMC', EndMarkedContent: 'EMC', MarkedContentPointWithProps: 'DP', MarkedContentPoint: 'MP', DrawObject: 'Do',
  ConcatTransformationMatrix: 'cm', PopGraphicsState: 'Q', PushGraphicsState: 'q', SetFlatness: 'i', SetGraphicsStateParams: 'gs', SetLineCapStyle: 'J', SetLineDashPattern: 'd', SetLineJoinStyle: 'j', SetLineMiterLimit: 'M', SetLineWidth: 'w', SetTextMatrix: 'Tm', SetRenderingIntent: 'ri',
  AppendRectangle: 're', BeginInlineImage: 'BI', BeginInlineImageData: 'ID', EndInlineImage: 'EI', ClipEvenOdd: 'W*', ClipNonZero: 'W', CloseAndStroke: 's', CloseFillEvenOddAndStroke: 'b*', CloseFillNonZeroAndStroke: 'b', ClosePath: 'h', AppendBezierCurve: 'c', CurveToReplicateFinalPoint: 'y', CurveToReplicateInitialPoint: 'v', EndPath: 'n', FillEvenOddAndStroke: 'B*', FillEvenOdd: 'f*', FillNonZeroAndStroke: 'B', FillNonZero: 'f', LegacyFillNonZero: 'F', LineTo: 'l', MoveTo: 'm', ShadingFill: 'sh', StrokePath: 'S',
  BeginText: 'BT', EndText: 'ET', MoveText: 'Td', MoveTextSetLeading: 'TD', NextLine: 'T*', SetCharacterSpacing: 'Tc', SetFontAndSize: 'Tf', SetTextHorizontalScaling: 'Tz', SetTextLineHeight: 'TL', SetTextRenderingMode: 'Tr', SetTextRise: 'Ts', SetWordSpacing: 'Tw', ShowText: 'Tj', ShowTextAdjusted: 'TJ', ShowTextLine: "'", ShowTextLineAndSpace: '"', Type3D0: 'd0', Type3D1: 'd1', BeginCompatibilitySection: 'BX', EndCompatibilitySection: 'EX',
});
module.exports = api;
// The PDFName whose decoded value is `value` (PDFName.of without decoding
// #xx escapes first), for names read from the engine. Not part of the API.
Object.defineProperty(module.exports, 'nameOfDecoded', {
  enumerable: false,
  value(value) {
    let name = names.get(value);
    if (name === undefined) { name = new PDFName(privateConstructor, value); names.set(value, name); }
    return name;
  },
});
