'use strict';
// pdf-lib's utility functions (src/utils, api/rotations), written for bm-pdf.
// Behaviour, argument handling and error messages follow pdf-lib 1.17.1.

// ------------------------------------------------------------ errors, async

const error = message => { throw new Error(message); };
const waitForTick = () => new Promise(resolve => setTimeout(resolve, 0));

// ------------------------------------------------------------ strings

const toCharCode = character => character.charCodeAt(0);
const toCodePoint = character => character.codePointAt(0);
const charFromCode = code => String.fromCharCode(code);
const charFromHexCode = hex => String.fromCharCode(parseInt(hex, 16));

function padStart(value, length, padChar) {
  const missing = length - value.length;
  return missing > 0 ? padChar.repeat(missing) + value : value;
}

const toHexStringOfMinLength = (num, minLength) => padStart(num.toString(16), minLength, '0').toUpperCase();
const toHexString = num => toHexStringOfMinLength(num, 2);

function copyStringIntoBuffer(str, buffer, offset) {
  for (let index = 0; index < str.length; index++) buffer[offset + index] = str.charCodeAt(index);
  return str.length;
}

const addRandomSuffix = (prefix, suffixLength = 4) => `${prefix}-${Math.floor(Math.random() * 10 ** suffixLength)}`;
const escapeRegExp = str => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const newlinePattern = '\\n|\\f|\\r|\\u000B';
const isNewline = text => /^[\n\f\r\u000B]$/.test(text);
const { cleanText } = require('../text/utils.js');

// Splits `text` into words ending at a break string (or a newline) and packs
// them greedily into lines no wider than `maxWidth`.
function breakTextIntoLines(text, wordBreaks, maxWidth, computeWidthOfText) {
  const rules = ['$'];
  for (const wordBreak of wordBreaks) {
    if (isNewline(wordBreak)) throw new TypeError('`wordBreak` must not include \\n|\\f|\\r|\\u000B');
    rules.push(wordBreak === '' ? '.' : escapeRegExp(wordBreak));
  }
  const words = cleanText(text).match(new RegExp(`(${newlinePattern})|((.*?)(${rules.join('|')}))`, 'gm'));
  const lines = [];
  let line = '';
  let width = 0;
  const flush = () => {
    if (line !== '') lines.push(line);
    line = '';
    width = 0;
  };
  for (const word of words) {
    if (isNewline(word)) {
      flush();
      continue;
    }
    const wordWidth = computeWidthOfText(word);
    if (width + wordWidth > maxWidth) flush();
    line += word;
    width += wordWidth;
  }
  flush();
  return lines;
}

const datePattern = /^D:(\d\d\d\d)(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?([+\-Z])?(\d\d)?'?(\d\d)?'?$/;

function parseDate(dateStr) {
  const match = dateStr.match(datePattern);
  if (!match) return undefined;
  const [, year, month = '01', day = '01', hours = '00', minutes = '00', seconds = '00', sign = 'Z', offsetHours = '00', offsetMinutes = '00'] = match;
  const zone = sign === 'Z' ? 'Z' : `${sign}${offsetHours}:${offsetMinutes}`;
  return new Date(`${year}-${month}-${day}T${hours}:${minutes}:${seconds}${zone}`);
}

function findLastMatch(value, regex) {
  let pos = 0;
  let last;
  while (pos < value.length) {
    const match = value.substring(pos).match(regex);
    if (!match) break;
    last = match;
    pos += (match.index ?? 0) + match[0].length;
  }
  return { match: last, pos };
}

// ------------------------------------------------------------ arrays

const last = array => array[array.length - 1];

function typedArrayFor(value) {
  if (value instanceof Uint8Array) return value;
  const bytes = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index++) bytes[index] = value.charCodeAt(index);
  return bytes;
}

function mergeIntoTypedArray(...arrays) {
  const parts = arrays.map(typedArrayFor);
  let size = 0;
  for (const array of arrays) size += array.length;
  const merged = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.length;
  }
  return merged;
}

function mergeUint8Arrays(arrays) {
  let size = 0;
  for (const array of arrays) size += array.length;
  const merged = new Uint8Array(size);
  let offset = 0;
  for (const array of arrays) {
    merged.set(array, offset);
    offset += array.length;
  }
  return merged;
}

function arrayAsString(array) {
  let text = '';
  for (let index = 0; index < array.length; index++) text += String.fromCharCode(array[index]);
  return text;
}

const byAscendingId = (a, b) => a.id - b.id;

function sortedUniq(array, indexer) {
  const unique = [];
  for (let index = 0; index < array.length; index++) {
    if (index === 0 || indexer(array[index]) !== indexer(array[index - 1])) unique.push(array[index]);
  }
  return unique;
}

function reverseArray(array) {
  for (let left = 0, right = array.length - 1; left < right; left++, right--) {
    const value = array[left];
    array[left] = array[right];
    array[right] = value;
  }
  return array;
}

function sum(array) {
  let total = 0;
  for (let index = 0; index < array.length; index++) total += array[index];
  return total;
}

function range(start, end) {
  const result = new Array(end - start);
  for (let index = 0; index < result.length; index++) result[index] = start + index;
  return result;
}

const pluckIndices = (array, indices) => indices.map(index => array[index]);

const canBeConvertedToUint8Array = input => input instanceof Uint8Array || input instanceof ArrayBuffer || typeof input === 'string';

function toUint8Array(input) {
  if (typeof input === 'string') return decodeFromBase64DataUri(input);
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (input instanceof Uint8Array) return input;
  throw new TypeError('`input` must be one of `string | ArrayBuffer | Uint8Array`');
}

// ------------------------------------------------------------ numbers

// Decimal text without exponent notation.
function numberToString(num) {
  let text = String(num);
  if (Math.abs(num) < 1) {
    const exponent = parseInt(num.toString().split('e-')[1]);
    if (exponent) {
      const negative = num < 0;
      const digits = (Math.abs(num) * 10 ** (exponent - 1)).toString().substring(2);
      text = `${negative ? '-' : ''}0.${'0'.repeat(exponent - 1)}${digits}`;
    }
  } else {
    const exponent = parseInt(num.toString().split('+')[1]);
    if (exponent > 20) text = (num / 10 ** (exponent - 20)).toString() + '0'.repeat(exponent - 20);
  }
  return text;
}

const sizeInBytes = n => Math.ceil(n.toString(2).length / 8);

function bytesFor(n) {
  const bytes = new Uint8Array(sizeInBytes(n));
  for (let index = 0; index < bytes.length; index++) bytes[index] = n >> ((bytes.length - 1 - index) * 8);
  return bytes;
}

// ------------------------------------------------------------ unicode

function invalidCodePoint(codePoint) { return new Error(`Invalid code point: 0x${toHexString(codePoint)}`); }

function utf8Encode(input, byteOrderMark = true) {
  const bytes = byteOrderMark ? [0xef, 0xbb, 0xbf] : [];
  for (let index = 0; index < input.length;) {
    const cp = input.codePointAt(index);
    if (cp < 0x80) {
      bytes.push(cp);
      index += 1;
    } else if (cp < 0x800) {
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
      index += 1;
    } else if (cp < 0x10000) {
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      index += 1;
    } else if (cp < 0x110000) {
      bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      index += 2;
    } else throw invalidCodePoint(cp);
  }
  return new Uint8Array(bytes);
}

const isWithinBMP = codePoint => codePoint >= 0 && codePoint <= 0xffff;
const hasSurrogates = codePoint => codePoint >= 0x10000 && codePoint <= 0x10ffff;
const highSurrogate = codePoint => Math.floor((codePoint - 0x10000) / 0x400) + 0xd800;
const lowSurrogate = codePoint => ((codePoint - 0x10000) % 0x400) + 0xdc00;

function utf16Encode(input, byteOrderMark = true) {
  const units = byteOrderMark ? [0xfeff] : [];
  for (let index = 0; index < input.length;) {
    const cp = input.codePointAt(index);
    if (cp < 0x10000) {
      units.push(cp);
      index += 1;
    } else if (cp < 0x110000) {
      units.push(highSurrogate(cp), lowSurrogate(cp));
      index += 2;
    } else throw invalidCodePoint(cp);
  }
  return new Uint16Array(units);
}

const hasBigEndianBOM = bytes => bytes[0] === 0xfe && bytes[1] === 0xff;
const hasLittleEndianBOM = bytes => bytes[0] === 0xff && bytes[1] === 0xfe;
const hasUtf16BOM = bytes => hasBigEndianBOM(bytes) || hasLittleEndianBOM(bytes);
const replacement = 0xfffd;

// UTF-16 bytes to text; without a byte order mark the input is big-endian.
// Unpaired surrogates and a trailing odd byte decode to U+FFFD.
function utf16Decode(input, byteOrderMark = true) {
  if (input.length <= 1) return String.fromCodePoint(replacement);
  const little = byteOrderMark && hasLittleEndianBOM(input);
  const unit = at => (little ? (input[at + 1] << 8) | input[at] : (input[at] << 8) | input[at + 1]);
  const isHigh = value => value >= 0xd800 && value <= 0xdbff;
  const isLow = value => value >= 0xdc00 && value <= 0xdfff;
  let index = byteOrderMark ? 2 : 0;
  const codePoints = [];
  while (input.length - index >= 2) {
    const first = unit(index);
    index += 2;
    if (isHigh(first)) {
      if (input.length - index < 2) {
        codePoints.push(replacement);
      } else {
        const second = unit(index);
        index += 2;
        if (isLow(second)) codePoints.push(first, second);
        else codePoints.push(replacement);
      }
    } else if (isLow(first)) {
      index += 2;
      codePoints.push(replacement);
    } else {
      codePoints.push(first);
    }
  }
  if (index < input.length) codePoints.push(replacement);
  return String.fromCodePoint(...codePoints);
}

// ------------------------------------------------------------ base64

const base64Chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const base64Values = new Uint8Array(256);
for (let index = 0; index < base64Chars.length; index++) base64Values[base64Chars.charCodeAt(index)] = index;

function encodeToBase64(bytes) {
  let text = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index];
    const b = bytes[index + 1];
    const c = bytes[index + 2];
    text += base64Chars[a >> 2] + base64Chars[((a & 3) << 4) | (b >> 4)] + base64Chars[((b & 15) << 2) | (c >> 6)] + base64Chars[c & 63];
  }
  const rest = bytes.length % 3;
  if (rest === 2) text = text.slice(0, -1) + '=';
  else if (rest === 1) text = text.slice(0, -2) + '==';
  return text;
}

function decodeFromBase64(base64) {
  let size = base64.length * 0.75;
  if (base64[base64.length - 1] === '=') size -= base64[base64.length - 2] === '=' ? 2 : 1;
  const bytes = new Uint8Array(size);
  let out = 0;
  for (let index = 0; index < base64.length; index += 4) {
    const a = base64Values[base64.charCodeAt(index)];
    const b = base64Values[base64.charCodeAt(index + 1)];
    const c = base64Values[base64.charCodeAt(index + 2)];
    const d = base64Values[base64.charCodeAt(index + 3)];
    bytes[out++] = (a << 2) | (b >> 4);
    bytes[out++] = ((b & 15) << 4) | (c >> 2);
    bytes[out++] = ((c & 3) << 6) | (d & 63);
  }
  return bytes;
}

const dataUriPrefix = /^(data)?:?([\w\/\+]+)?;?(charset=[\w-]+|base64)?.*,/i;

function decodeFromBase64DataUri(dataUri) {
  const trimmed = dataUri.trim();
  const match = trimmed.substring(0, 100).match(dataUriPrefix);
  return decodeFromBase64(match ? trimmed.substring(match[0].length) : trimmed);
}

// ------------------------------------------------------------ PDFDocEncoding

const docEncoding = new Uint16Array(256);
for (let index = 0; index < 256; index++) docEncoding[index] = index;
docEncoding[0x16] = 0x17;
[0x2d8, 0x2c7, 0x2c6, 0x2d9, 0x2dd, 0x2db, 0x2da, 0x2dc].forEach((cp, index) => { docEncoding[0x18 + index] = cp; });
docEncoding[0x7f] = 0xfffd;
[0x2022, 0x2020, 0x2021, 0x2026, 0x2014, 0x2013, 0x0192, 0x2044, 0x2039, 0x203a, 0x2212, 0x2030, 0x201e, 0x201c, 0x201d, 0x2018,
  0x2019, 0x201a, 0x2122, 0xfb01, 0xfb02, 0x0141, 0x0152, 0x0160, 0x0178, 0x017d, 0x0131, 0x0142, 0x0153, 0x0161, 0x017e, 0xfffd,
  0x20ac].forEach((cp, index) => { docEncoding[0x80 + index] = cp; });
docEncoding[0xad] = 0xfffd;

function pdfDocEncodingDecode(bytes) {
  let text = '';
  for (let index = 0; index < bytes.length; index++) text += String.fromCharCode(docEncoding[bytes[index]]);
  return text;
}

// ------------------------------------------------------------ objects

const values = obj => Object.keys(obj).map(key => obj[key]);

const standardFontNames = ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique', 'Helvetica', 'Helvetica-Bold',
  'Helvetica-Oblique', 'Helvetica-BoldOblique', 'Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic', 'Symbol', 'ZapfDingbats'];
const isStandardFont = input => standardFontNames.includes(input);

const rectanglesAreEqual = (a, b) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

// ------------------------------------------------------------ validators

const backtick = value => `\`${value}\``;
const singleQuote = value => `'${value}'`;
const formatValue = value => (typeof value === 'string' ? singleQuote(value) : value === undefined ? backtick(value) : value);
const allowedList = allowed => (Array.isArray(allowed) ? allowed : values(allowed));

function createValueErrorMsg(value, valueName, allowed) {
  return `${backtick(valueName)} must be one of ${allowed.map(formatValue).join(' or ')}, but was actually ${formatValue(value)}`;
}

function assertIsOneOf(value, valueName, allowedValues) {
  const allowed = allowedList(allowedValues);
  for (const candidate of allowed) if (value === candidate) return;
  throw new TypeError(createValueErrorMsg(value, valueName, allowed));
}

const assertIsOneOfOrUndefined = (value, valueName, allowedValues) => assertIsOneOf(value, valueName, allowedList(allowedValues).concat(undefined));

function assertIsSubset(list, valueName, allowedValues) {
  const allowed = allowedList(allowedValues);
  for (const value of list) assertIsOneOf(value, valueName, allowed);
}

function getType(value) {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return 'string';
  if (isNaN(value)) return 'NaN';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'symbol') return 'symbol';
  if (typeof value === 'bigint') return 'bigint';
  if (value.constructor && value.constructor.name) return value.constructor.name;
  if (value.name) return value.name;
  if (value.constructor) return String(value.constructor);
  return String(value);
}

const primitiveTypes = new Set(['null', 'undefined', 'string', 'number', 'boolean', 'symbol', 'bigint']);

function isType(value, type) {
  switch (type) {
    case 'null': return value === null;
    case 'undefined': return value === undefined;
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && !isNaN(value);
    case 'boolean': return typeof value === 'boolean';
    case 'symbol': return typeof value === 'symbol';
    case 'bigint': return typeof value === 'bigint';
    case Date: return value instanceof Date;
    case Array: return value instanceof Array;
    case Uint8Array: return value instanceof Uint8Array;
    case ArrayBuffer: return value instanceof ArrayBuffer;
    case Function: return value instanceof Function;
    default: return value instanceof type[0];
  }
}

const builtinTypeNames = new Map([[Array, 'Array'], [Uint8Array, 'Uint8Array'], [ArrayBuffer, 'ArrayBuffer']]);

function createTypeErrorMsg(value, valueName, types) {
  const names = types.map(type => {
    if (primitiveTypes.has(type)) return backtick(type);
    if (builtinTypeNames.has(type)) return backtick(builtinTypeNames.get(type));
    return backtick(type[1]);
  });
  return `${backtick(valueName)} must be of type ${names.join(' or ')}, but was actually of type ${backtick(getType(value))}`;
}

function assertIs(value, valueName, types) {
  for (const type of types) if (isType(value, type)) return;
  throw new TypeError(createTypeErrorMsg(value, valueName, types));
}

const assertOrUndefined = (value, valueName, types) => assertIs(value, valueName, types.concat('undefined'));

function assertEachIs(list, valueName, types) {
  for (const value of list) assertIs(value, valueName, types);
}

function assertRange(value, valueName, min, max) {
  assertIs(value, valueName, ['number']);
  assertIs(min, 'min', ['number']);
  assertIs(max, 'max', ['number']);
  max = Math.max(min, max);
  if (value < min || value > max) throw new Error(`${backtick(valueName)} must be at least ${min} and at most ${max}, but was actually ${value}`);
}

function assertRangeOrUndefined(value, valueName, min, max) {
  assertIs(value, valueName, ['number', 'undefined']);
  if (typeof value === 'number') assertRange(value, valueName, min, max);
}

function assertMultiple(value, valueName, multiplier) {
  assertIs(value, valueName, ['number']);
  if (value % multiplier !== 0) throw new Error(`${backtick(valueName)} must be a multiple of ${multiplier}, but was actually ${value}`);
}

function assertInteger(value, valueName) {
  if (!Number.isInteger(value)) throw new Error(`${backtick(valueName)} must be an integer, but was actually ${value}`);
}

function assertPositive(value, valueName) {
  if (![1, 0].includes(Math.sign(value))) throw new Error(`${backtick(valueName)} must be a positive number or 0, but was actually ${value}`);
}

// ------------------------------------------------------------ rotations

const degreesToRadians = degree => (degree * Math.PI) / 180;
const radiansToDegrees = radian => (radian * 180) / Math.PI;

function toRadians(rotation) {
  if (rotation.type === 'radians') return rotation.angle;
  if (rotation.type === 'degrees') return degreesToRadians(rotation.angle);
  return error(`Invalid rotation: ${JSON.stringify(rotation)}`);
}

function toDegrees(rotation) {
  if (rotation.type === 'radians') return radiansToDegrees(rotation.angle);
  if (rotation.type === 'degrees') return rotation.angle;
  return error(`Invalid rotation: ${JSON.stringify(rotation)}`);
}

// 0, 90, 180 or 270 for multiples of 90 degrees; 0 for any other angle.
function reduceRotation(degreeAngle = 0) {
  const quadrants = (degreeAngle / 90) % 4;
  return quadrants === 1 || quadrants === 2 || quadrants === 3 ? quadrants * 90 : 0;
}

function adjustDimsForRotation(dims, degreeAngle = 0) {
  const rotation = reduceRotation(degreeAngle);
  return rotation === 90 || rotation === 270 ? { width: dims.height, height: dims.width } : { width: dims.width, height: dims.height };
}

function rotateRectangle(rectangle, borderWidth = 0, degreeAngle = 0) {
  const { x, y, width: w, height: h } = rectangle;
  const b = borderWidth / 2;
  switch (reduceRotation(degreeAngle)) {
    case 90: return { x: x - h + b, y: y - b, width: h, height: w };
    case 180: return { x: x - w + b, y: y - h + b, width: w, height: h };
    case 270: return { x: x - b, y: y - w + b, width: h, height: w };
    default: return { x: x - b, y: y - b, width: w, height: h };
  }
}

// ------------------------------------------------------------ random numbers

// Deterministic pseudo random numbers in [0, 1) for distinct names.
class SimpleRNG {
  static withSeed = seed => new SimpleRNG(seed);
  constructor(seed) { this.seed = seed; }
  nextInt() {
    const x = Math.sin(this.seed++) * 10000;
    return x - Math.floor(x);
  }
}

module.exports = {
  error, waitForTick,
  toCharCode, toCodePoint, charFromCode, charFromHexCode, padStart, toHexStringOfMinLength, toHexString, copyStringIntoBuffer,
  addRandomSuffix, escapeRegExp, breakTextIntoLines, parseDate, findLastMatch,
  last, typedArrayFor, mergeIntoTypedArray, mergeUint8Arrays, arrayAsString, byAscendingId, sortedUniq, reverseArray, sum, range,
  pluckIndices, canBeConvertedToUint8Array, toUint8Array,
  numberToString, sizeInBytes, bytesFor,
  utf8Encode, utf16Encode, utf16Decode, isWithinBMP, hasSurrogates, highSurrogate, lowSurrogate, hasUtf16BOM,
  encodeToBase64, decodeFromBase64, decodeFromBase64DataUri, pdfDocEncodingDecode,
  values, isStandardFont, rectanglesAreEqual,
  backtick, singleQuote, createValueErrorMsg, assertIsOneOf, assertIsOneOfOrUndefined, assertIsSubset, getType, isType,
  createTypeErrorMsg, assertIs, assertOrUndefined, assertEachIs, assertRange, assertRangeOrUndefined, assertMultiple, assertInteger,
  assertPositive,
  degreesToRadians, radiansToDegrees, toRadians, toDegrees, reduceRotation, adjustDimsForRotation, rotateRectangle,
  SimpleRNG,
};
