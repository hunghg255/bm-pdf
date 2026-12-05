'use strict';

const { deflateSync } = require('node:zlib');

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let index = 0; index < 8; index++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
}

function chunk(name, payload) {
  const type = Buffer.from(name);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(payload.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, payload])));
  return Buffer.concat([length, type, payload, crc]);
}

function paeth(left, up, corner) {
  const prediction = left + up - corner;
  const distances = [Math.abs(prediction - left), Math.abs(prediction - up), Math.abs(prediction - corner)];
  return distances[0] <= distances[1] && distances[0] <= distances[2] ? left : distances[1] <= distances[2] ? up : corner;
}

function makePng({ width = 9, height = 7, depth = 8, color = 6, interlace = false, pixel, palette, transparency, filter, split = false } = {}) {
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color];
  const maximum = (2 ** depth) - 1;
  const getPixel = pixel ?? ((horizontal, vertical) => Array.from({ length: channels }, (_, channel) => ((horizontal * 19 + vertical * 23 + channel * 31) % (maximum + 1))));
  const passes = interlace ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  const scanlines = [];
  for (const [startX, startY, stepX, stepY] of passes) {
    const columns = Math.max(0, Math.ceil((width - startX) / stepX));
    const rows = Math.max(0, Math.ceil((height - startY) / stepY));
    if (!columns || !rows) continue;
    const rowSize = Math.ceil(columns * channels * depth / 8);
    const stride = Math.max(1, Math.ceil(channels * depth / 8));
    let previous = Buffer.alloc(rowSize);
    for (let rowIndex = 0; rowIndex < rows; rowIndex++) {
      const row = Buffer.alloc(rowSize);
      for (let column = 0; column < columns; column++) {
        const values = getPixel(startX + column * stepX, startY + rowIndex * stepY);
        values.forEach((value, channel) => {
          const sample = column * channels + channel;
          if (depth === 16) row.writeUInt16BE(value, sample * 2);
          else if (depth === 8) row[sample] = value;
          else row[Math.floor(sample * depth / 8)] |= value << (8 - depth - (sample * depth) % 8);
        });
      }
      const kind = filter ?? rowIndex % 5;
      const encoded = Buffer.alloc(rowSize + 1);
      encoded[0] = kind;
      for (let index = 0; index < rowSize; index++) {
        const left = index >= stride ? row[index - stride] : 0;
        const up = previous[index];
        const corner = index >= stride ? previous[index - stride] : 0;
        const prediction = [0, left, up, Math.floor((left + up) / 2), paeth(left, up, corner)][kind];
        encoded[index + 1] = (row[index] - prediction) & 255;
      }
      scanlines.push(encoded);
      previous = row;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = depth;
  header[9] = color;
  header[12] = Number(interlace);
  const data = deflateSync(Buffer.concat(scanlines));
  const chunks = [chunk('IHDR', header)];
  if (palette) chunks.push(chunk('PLTE', Buffer.from(palette)));
  if (transparency) chunks.push(chunk('tRNS', Buffer.from(transparency)));
  if (split) {
    const middle = Math.floor(data.length / 2);
    chunks.push(chunk('IDAT', data.subarray(0, middle)), chunk('IDAT', data.subarray(middle)));
  } else chunks.push(chunk('IDAT', data));
  chunks.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ...chunks]);
}

module.exports = { makePng, chunk };
