'use strict';
// The Zig engine reports failures as error names (e.g. `InvalidXrefStream`),
// which Node-API delivers as an Error whose message and `code` are that name.
// Before they reach callers, native errors get a readable message (the name
// stays in `code` and at the end of the message), and errors that pdf-lib
// reports with its own error classes become instances of those classes.

const errors = require('../core/errors');

const messages = {
  OutOfMemory: 'Out of memory',
  EncryptedPdf: 'The PDF is encrypted',
  PdfTooLarge: 'The PDF is larger than this engine supports',
  InvalidPdfHeader: 'Not a PDF file: no %PDF- header was found',
  UnexpectedEndOfPdf: 'The PDF ends unexpectedly (truncated file?)',
  MissingCatalog: 'The PDF has no document catalog (/Root)',
  InvalidCatalog: 'The PDF\'s document catalog is invalid',
  MissingPageTree: 'The PDF has no page tree (/Pages)',
  InvalidPageTree: 'The PDF\'s page tree is invalid',
  CyclicPageTree: 'The PDF\'s page tree contains a cycle',
  PageTreeTooDeep: 'The PDF\'s page tree is nested too deeply',
  CyclicXref: 'The PDF\'s cross-reference sections refer to each other in a cycle',
  MissingStartXref: 'The PDF has no startxref and its objects could not be recovered',
  ObjectNestingTooDeep: 'An object in the PDF is nested too deeply',
  DecodedStreamTooLarge: 'A stream in the PDF decodes to more data than allowed',
  TooManyObjects: 'The PDF has more objects than this engine supports',
  TooManyPages: 'The document has more pages than this engine supports',
  InvalidPageIndex: 'Page index out of range',
  InvalidImage: 'The image data is not a valid image',
  InvalidJpeg: 'The data is not a valid JPEG image',
  MissingJpegFrame: 'The JPEG image has no frame header (SOF marker)',
  UnsupportedJpegChannels: 'JPEG images must have 1, 3 or 4 color channels',
  InvalidPng: 'The data is not a valid PNG image',
  MissingPngHeader: 'The data is not a PNG image (no PNG signature)',
  InvalidPngChecksum: 'The PNG image is corrupt (checksum mismatch)',
  IncompletePng: 'The PNG image is truncated',
  AnimatedPngUnsupported: 'Animated PNG images are not supported',
  ImageTooLarge: 'The image is too large',
  InvalidCustomFont: 'The font data could not be used as a custom font',
  InvalidStandardFont: 'Unknown standard font name',
  CharacterNotInWinAnsi: 'The text contains a character that this standard font (WinAnsi encoding) cannot encode; embed a custom font for it',
  CharacterNotInSymbol: 'The text contains a character that the Symbol font cannot encode',
  CharacterNotInZapfDingbats: 'The text contains a character that the ZapfDingbats font cannot encode',
  InvalidColor: 'Invalid color',
  InvalidOpacity: 'Opacity must be a number from 0 to 1',
  NonFiniteNumber: 'A number option is not finite (NaN or Infinity)',
  InvalidSvgCommand: 'Invalid SVG path command',
  SvgMustBeginWithMove: 'An SVG path must begin with a move (M or m) command',
  InvalidFieldName: 'Invalid form field name',
  UnknownFormField: 'No form field with that reference exists',
  WidgetPageNotFound: 'The widget\'s page is not part of this document',
  InvalidFontSize: 'Invalid font size',
  ExceededMaxLength: 'The text is longer than the field\'s maximum length',
  UnsupportedStreamFilter: 'The PDF uses a stream filter that is not supported',
  InvalidFlateStream: 'A Flate-compressed stream in the PDF is corrupt',
};

// "InvalidXrefStream" -> "Invalid xref stream"; keeps acronyms such as DA.
function humanize(code) {
  const words = code.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(' ');
  return words.map((word, index) => (index > 0 && /^[A-Z][a-z]+$/.test(word) ? word.toLowerCase() : word)).join(' ');
}

const nativeCode = /^[A-Z][A-Za-z0-9]+$/;

function isRawNativeError(error) {
  return error instanceof Error && typeof error.code === 'string' && error.message === error.code && nativeCode.test(error.code);
}

// Returns the error to throw for a native failure. `context.fieldName` lets
// form errors carry the field name as pdf-lib's messages do.
function translate(error, context) {
  if (!isRawNativeError(error)) return error;
  const code = error.code;
  let result;
  if (code === 'EncryptedPdf') result = new errors.EncryptedPDFError();
  else if (code === 'MultiSelectValue') result = new errors.MultiSelectValueError();
  else if (code === 'MissingPageContentsEmbedding') result = new errors.MissingPageContentsEmbeddingError();
  else if (code === 'MissingDAEntry' && context?.fieldName !== undefined) result = new errors.MissingDAEntryError(context.fieldName);
  else if (code === 'MissingTfOperator' && context?.fieldName !== undefined) result = new errors.MissingTfOperatorError(context.fieldName);
  if (result) {
    Object.defineProperty(result, 'code', { value: code, enumerable: true, writable: true, configurable: true });
    return result;
  }
  const original = error.message;
  // V8 formats the stack on first read, from the message at that time: read
  // it before changing the message, then swap the message in it.
  const stack = error.stack;
  error.message = `${messages[code] ?? humanize(code)} (${code})`;
  if (typeof stack === 'string' && stack.includes(original)) error.stack = stack.replace(original, error.message);
  return error;
}

function wrapFunction(fn) {
  const wrapped = function () {
    try {
      return fn.apply(this, arguments);
    } catch (error) {
      throw translate(error);
    }
  };
  Object.defineProperty(wrapped, 'name', { value: fn.name });
  Object.defineProperty(wrapped, 'length', { value: fn.length });
  return wrapped;
}

const wrappedBindings = new WeakSet();

// Wraps the binding's functions, and NativeDocument's static and prototype
// methods, in place so every caller gets translated errors.
function wrapBinding(binding) {
  if (wrappedBindings.has(binding)) return binding;
  wrappedBindings.add(binding);
  for (const name of Object.keys(binding)) {
    const value = binding[name];
    if (typeof value !== 'function') continue;
    if (/^[A-Z]/.test(name) && value.prototype) {
      for (const target of [value, value.prototype]) {
        for (const member of Object.getOwnPropertyNames(target)) {
          if (member === 'constructor' || member === 'prototype' || member === 'length' || member === 'name') continue;
          const descriptor = Object.getOwnPropertyDescriptor(target, member);
          if (typeof descriptor.value !== 'function' || !descriptor.writable && !descriptor.configurable) continue;
          Object.defineProperty(target, member, { ...descriptor, value: wrapFunction(descriptor.value) });
        }
      }
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(binding, name);
    if (descriptor && (descriptor.writable || descriptor.configurable)) binding[name] = wrapFunction(value);
  }
  return binding;
}

module.exports = { translate, wrapBinding, humanize, isRawNativeError };
