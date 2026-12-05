'use strict';

const { cleanText, lineSplit, mergeLines, charAtIndex, charSplit } = require('./text-utils');

class CombedTextLayoutError extends Error {
  constructor(lineLength, cellCount) { super(`Failed to layout combed text as lineLength=${lineLength} is greater than cellCount=${cellCount}`); }
}

function sizeFor(lines, font, bounds, multiline) {
  for (let size = 4; size < 500; size++) {
    let used = 0;
    for (const line of lines) {
      used++;
      let remaining = bounds.width;
      const words = line.split(' ');
      for (const [index, word] of words.entries()) {
        const width = font.widthOfTextAtSize(word + (index === words.length - 1 ? '' : ' '), size);
        remaining -= width;
        if (remaining <= 0) { used++; remaining = bounds.width - width; }
      }
    }
    if (!multiline && used > lines.length) return size - 1;
    const height = font.heightAtSize(size);
    if ((height + height * 0.2) * used > Math.abs(bounds.height)) return size - 1;
  }
  return 500;
}

function horizontal(bounds, alignment, width) {
  return alignment === 1 ? bounds.x + bounds.width / 2 - width / 2 : alignment === 2 ? bounds.x + bounds.width - width : bounds.x;
}

function initialLimits(bounds) {
  return { minX: bounds.x, minY: bounds.y, maxX: bounds.x + bounds.width, maxY: bounds.y + bounds.height };
}

function enclosingBounds(limits, positions) {
  let { minX, minY, maxX, maxY } = limits;
  for (const { x, y, width, height } of positions) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x + width > maxX) maxX = x + width;
    if (y + height > maxY) maxY = y + height;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function splitOutLine(input, maximum, font, fontSize) {
  let end = input.length;
  while (end > 0) {
    const line = input.substring(0, end);
    const encoded = font.encodeText(line);
    const width = font.widthOfTextAtSize(line, fontSize);
    if (width < maximum) return { line, encoded, width, remainder: input.substring(end) || undefined };
    let whitespace = 0;
    for (let index = line.length; index > 0; index--) if (/\s/.test(line[index])) { whitespace = index; break; }
    end = whitespace;
  }
  return { line: input, encoded: font.encodeText(input), width: font.widthOfTextAtSize(input, fontSize), remainder: undefined };
}

function layoutSinglelineText(text, { alignment, fontSize, font, bounds }) {
  const line = mergeLines(cleanText(text));
  if (fontSize === undefined || fontSize === 0) fontSize = sizeFor([line], font, bounds, false);
  const encoded = font.encodeText(line);
  const width = font.widthOfTextAtSize(line, fontSize);
  const height = font.heightAtSize(fontSize, { descender: false });
  const x = horizontal(bounds, alignment, width);
  const y = bounds.y + (bounds.height / 2 - height / 2);
  return { fontSize, line: { text: line, encoded, width, height, x, y }, bounds: { x, y, width, height } };
}

function layoutMultilineText(text, { alignment, fontSize, font, bounds }) {
  const inputs = lineSplit(cleanText(text));
  if (fontSize === undefined || fontSize === 0) fontSize = sizeFor(inputs, font, bounds, true);
  const height = font.heightAtSize(fontSize);
  const lineHeight = height + height * 0.2;
  const lines = [];
  const limits = initialLimits(bounds);
  let y = bounds.y + bounds.height;
  for (const input of inputs) {
    let remainder = input;
    while (remainder !== undefined) {
      const selected = splitOutLine(remainder, bounds.width, font, fontSize);
      const x = horizontal(bounds, alignment, selected.width);
      y -= lineHeight;
      lines.push({ text: selected.line, encoded: selected.encoded, width: selected.width, height, x, y });
      remainder = selected.remainder?.trim();
    }
  }
  return { fontSize, lineHeight, lines, bounds: enclosingBounds(limits, lines) };
}

function combedSizeFor(line, font, bounds, cellCount) {
  const cellWidth = bounds.width / cellCount;
  const characters = charSplit(line);
  for (let candidate = 4; candidate < 500; candidate++) {
    if (characters.some(character => font.widthOfTextAtSize(character, candidate) > cellWidth * 0.75) || font.heightAtSize(candidate, { descender: false }) > bounds.height) return candidate - 1;
  }
  return 500;
}

function layoutCombedText(text, { fontSize, font, bounds, cellCount }) {
  const line = mergeLines(cleanText(text));
  if (line.length > cellCount) throw new CombedTextLayoutError(line.length, cellCount);
  if (fontSize === undefined || fontSize === 0) fontSize = combedSizeFor(line, font, bounds, cellCount);
  const cellWidth = bounds.width / cellCount;
  const height = font.heightAtSize(fontSize, { descender: false });
  const y = bounds.y + (bounds.height / 2 - height / 2);
  const cells = [];
  const limits = initialLimits(bounds);
  let charOffset = 0;
  for (let cellOffset = 0; cellOffset < cellCount; cellOffset++) {
    const [character, length] = charAtIndex(line, charOffset);
    const encoded = font.encodeText(character);
    const width = font.widthOfTextAtSize(character, fontSize);
    const cellCenter = bounds.x + (cellWidth * cellOffset + cellWidth / 2);
    const x = cellCenter - width / 2;
    cells.push({ text: line, encoded, width, height, x, y });
    charOffset += length;
  }
  return { fontSize, cells, bounds: enclosingBounds(limits, cells) };
}

function layoutText(text, font, bounds, mode, alignment, preferred, count) {
  const options = { font, bounds, alignment, fontSize: preferred, cellCount: count };
  const result = mode === 'combed' ? layoutCombedText(text, options) : mode === 'multiline' ? layoutMultilineText(text, options) : layoutSinglelineText(text, options);
  const positions = mode === 'combed' ? result.cells : mode === 'multiline' ? result.lines : [result.line];
  const lines = positions.map(line => ({ ...line, encoded: line.encoded.toString().slice(1, -1) }));
  return { font: font.id, fontName: font.name, fontSize: result.fontSize, lines, lineHeight: result.lineHeight };
}

module.exports = { layoutText, layoutSinglelineText, layoutMultilineText, layoutCombedText, CombedTextLayoutError };
