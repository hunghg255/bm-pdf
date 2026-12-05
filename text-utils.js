'use strict';

const binding = require('./zig-out/bm-pdf.node');

function cleanText(text) {
  if (typeof text !== 'string' && !(text instanceof String)) throw new TypeError('Expected text');
  const units = binding.cleanTextUnits(Array.from({ length: text.length }, (_, index) => text.charCodeAt(index)));
  let result = '';
  for (let start = 0; start < units.length; start += 8192) result += String.fromCharCode(...units.slice(start, start + 8192));
  return result;
}

const newlineChars = ['\n', '\f', '\r', '\u000B'];
const escapedNewlineChars = ['\\n', '\\f', '\\r', '\\u000B'];
const isNewlineChar = text => /^[\n\f\r\u000B]$/.test(text);
const lineSplit = text => text.split(/[\n\f\r\u000B]/);
const mergeLines = text => text.replace(/[\n\f\r\u000B]/g, ' ');

function charAtIndex(text, index) {
  const first = text.charCodeAt(index);
  const next = index + 1;
  let length = 1;
  if (first >= 0xd800 && first <= 0xdbff && text.length > next) {
    const second = text.charCodeAt(next);
    if (second >= 0xdc00 && second <= 0xdfff) length = 2;
  }
  return [text.slice(index, index + length), length];
}

function charSplit(text) {
  const characters = [];
  for (let index = 0; index < text.length;) {
    const [character, length] = charAtIndex(text, index);
    characters.push(character);
    index += length;
  }
  return characters;
}

module.exports = { cleanText, newlineChars, escapedNewlineChars, isNewlineChar, lineSplit, mergeLines, charAtIndex, charSplit };
