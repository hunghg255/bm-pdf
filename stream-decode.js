'use strict';

const { PDFName, PDFNumber } = require('./operators');
const { PDFArray, PDFDict } = require('./collection-objects');
const { UnexpectedObjectTypeError } = require('./pdf-context');
const { Stream, FlateStream, LZWStream, Ascii85Stream, AsciiHexStream, RunLengthStream } = require('./stream-readers');

class UnsupportedEncodingError extends Error {
  constructor(encoding) { super(`${encoding} stream encoding not supported`); }
}

function decodeFilter(stream, filter, parameters) {
  switch (filter.asString()) {
    case '/FlateDecode': return new FlateStream(stream);
    case '/LZWDecode': {
      const earlyChange = parameters instanceof PDFDict ? parameters.lookup(PDFName.of('EarlyChange')) : undefined;
      return new LZWStream(stream, undefined, earlyChange instanceof PDFNumber ? earlyChange.asNumber() : 1);
    }
    case '/ASCII85Decode': return new Ascii85Stream(stream);
    case '/ASCIIHexDecode': return new AsciiHexStream(stream);
    case '/RunLengthDecode': return new RunLengthStream(stream);
    default: throw new UnsupportedEncodingError(filter.asString());
  }
}

function decodePDFRawStream({ dict, contents }) {
  let stream = new Stream(contents);
  const filter = dict.lookup(PDFName.of('Filter'));
  const DecodeParms = dict.lookup(PDFName.of('DecodeParms'));
  if (filter instanceof PDFName) stream = decodeFilter(stream, filter, DecodeParms);
  else if (filter instanceof PDFArray) {
    for (let index = 0, length = filter.size(); index < length; index++) stream = decodeFilter(stream, filter.lookup(index, PDFName), DecodeParms && DecodeParms.lookupMaybe(index, PDFDict));
  } else if (filter) throw new UnexpectedObjectTypeError([PDFName, PDFArray], filter);
  return stream;
}

module.exports = { decodePDFRawStream, UnsupportedEncodingError };
