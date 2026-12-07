'use strict';

// Upstream pdf-lib error classes (src/core/errors.ts and src/api/errors.ts).
// Messages match upstream exactly. Unlike the ES5 build of pdf-lib 1.17.1,
// whose instances lose their subclass prototype, these are real subclasses so
// `instanceof` works as the TypeScript source intends.

const formatPosition = position => `(line:${position.line} col:${position.column} offset=${position.offset})`;
const arrayAsString = array => { let text = ''; for (let index = 0, length = array.length; index < length; index++) text += String.fromCharCode(array[index]); return text; };

class ReparseError extends Error { constructor(className, methodName) { super(`Cannot call ${className}.${methodName}() more than once`); } }
class MissingCatalogError extends Error { constructor(ref) { super(`Missing catalog (ref=${ref})`); } }
class MissingPageContentsEmbeddingError extends Error { constructor() { super("Can't embed page with missing Contents"); } }
class UnrecognizedStreamTypeError extends Error {
  constructor(stream) {
    // Upstream misspells `constructor` here; keep the resulting lookup order.
    const streamType = stream?.contructor?.name ?? stream?.name ?? stream;
    super(`Unrecognized stream type: ${streamType}`);
  }
}
class PageEmbeddingMismatchedContextError extends Error { constructor() { super('Found mismatched contexts while embedding pages. All pages in the array passed to `PDFDocument.embedPages()` must be from the same document.'); } }
class InvalidPDFDateStringError extends Error { constructor(value) { super(`Attempted to convert "${value}" to a date, but it does not match the PDF date string format.`); } }
class InvalidTargetIndexError extends Error { constructor(targetIndex, Count) { super(`Invalid targetIndex specified: targetIndex=${targetIndex} must be less than Count=${Count}`); } }
class CorruptPageTreeError extends Error { constructor(targetIndex, operation) { super(`Failed to ${operation} at targetIndex=${targetIndex} due to corrupt page tree: It is likely that one or more 'Count' entries are invalid`); } }
class IndexOutOfBoundsError extends Error { constructor(index, min, max) { super(`index should be at least ${min} and at most ${max}, but was actually ${index}`); } }
class InvalidAcroFieldValueError extends Error { constructor() { super('Attempted to set invalid field value'); } }
class MultiSelectValueError extends Error { constructor() { super('Attempted to select multiple values for single-select field'); } }
class MissingDAEntryError extends Error { constructor(fieldName) { super(`No /DA (default appearance) entry found for field: ${fieldName}`); } }
class MissingTfOperatorError extends Error { constructor(fieldName) { super(`No Tf operator found for DA of field: ${fieldName}`); } }

class NumberParsingError extends Error { constructor(pos, value) { super(`Failed to parse number ${formatPosition(pos)}: "${value}"`); } }
class PDFParsingError extends Error { constructor(pos, details) { super(`Failed to parse PDF document ${formatPosition(pos)}: ${details}`); } }
class NextByteAssertionError extends PDFParsingError { constructor(pos, expectedByte, actualByte) { super(pos, `Expected next byte to be ${expectedByte} but it was actually ${actualByte}`); } }
class PDFObjectParsingError extends PDFParsingError { constructor(pos, byte) { super(pos, `Failed to parse PDF object starting with the following byte: ${byte}`); } }
class PDFInvalidObjectParsingError extends PDFParsingError { constructor(pos) { super(pos, 'Failed to parse invalid PDF object'); } }
class PDFStreamParsingError extends PDFParsingError { constructor(pos) { super(pos, 'Failed to parse PDF stream'); } }
class UnbalancedParenthesisError extends PDFParsingError { constructor(pos) { super(pos, 'Failed to parse PDF literal string due to unbalanced parenthesis'); } }
class StalledParserError extends PDFParsingError { constructor(pos) { super(pos, 'Parser stalled'); } }
class MissingPDFHeaderError extends PDFParsingError { constructor(pos) { super(pos, 'No PDF header found'); } }
class MissingKeywordError extends PDFParsingError { constructor(pos, keyword) { super(pos, `Did not find expected keyword '${arrayAsString(keyword)}'`); } }

class EncryptedPDFError extends Error { constructor() { super('Input document to `PDFDocument.load` is encrypted. You can use `PDFDocument.load(..., { ignoreEncryption: true })` if you wish to load the document anyways.'); } }
class FontkitNotRegisteredError extends Error { constructor() { super('Input to `PDFDocument.embedFont` was a custom font, but no `fontkit` instance was found. You must register a `fontkit` instance with `PDFDocument.registerFontkit(...)` before embedding custom fonts.'); } }
class ForeignPageError extends Error { constructor() { super('A `page` passed to `PDFDocument.addPage` or `PDFDocument.insertPage` was from a different (foreign) PDF document. If you want to copy pages from one PDFDocument to another, you must use `PDFDocument.copyPages(...)` to copy the pages before adding or inserting them.'); } }
class RemovePageFromEmptyDocumentError extends Error { constructor() { super('PDFDocument has no pages so `PDFDocument.removePage` cannot be called'); } }
class NoSuchFieldError extends Error { constructor(name) { super(`PDFDocument has no form field with the name "${name}"`); } }
class UnexpectedFieldTypeError extends Error {
  constructor(name, expected, actual) {
    const expectedType = expected?.name;
    const actualType = actual?.constructor?.name ?? actual;
    super(`Expected field "${name}" to be of type ${expectedType}, but it is actually of type ${actualType}`);
  }
}
class MissingOnValueCheckError extends Error { constructor(onValue) { super(`Failed to select check box due to missing onValue: "${onValue}"`); } }
class FieldAlreadyExistsError extends Error { constructor(name) { super(`A field already exists with the specified name: "${name}"`); } }
class InvalidFieldNamePartError extends Error { constructor(namePart) { super(`Field name contains invalid component: "${namePart}"`); } }
class FieldExistsAsNonTerminalError extends Error { constructor(name) { super(`A non-terminal field already exists with the specified name: "${name}"`); } }
class RichTextFieldReadError extends Error { constructor(fieldName) { super(`Reading rich text fields is not supported: Attempted to read rich text field: ${fieldName}`); } }
class ExceededMaxLengthError extends Error { constructor(textLength, maxLength, name) { super(`Attempted to set text with length=${textLength} for TextField with maxLength=${maxLength} and name=${name}`); } }
class InvalidMaxLengthError extends Error { constructor(textLength, maxLength, name) { super(`Attempted to set maxLength=${maxLength}, which is less than ${textLength}, the length of this field's current value (name=${name})`); } }

module.exports = {
  ReparseError, MissingCatalogError, MissingPageContentsEmbeddingError, UnrecognizedStreamTypeError, PageEmbeddingMismatchedContextError,
  InvalidPDFDateStringError, InvalidTargetIndexError, CorruptPageTreeError, IndexOutOfBoundsError, InvalidAcroFieldValueError,
  MultiSelectValueError, MissingDAEntryError, MissingTfOperatorError, NumberParsingError, PDFParsingError, NextByteAssertionError,
  PDFObjectParsingError, PDFInvalidObjectParsingError, PDFStreamParsingError, UnbalancedParenthesisError, StalledParserError,
  MissingPDFHeaderError, MissingKeywordError, EncryptedPDFError, FontkitNotRegisteredError, ForeignPageError,
  RemovePageFromEmptyDocumentError, NoSuchFieldError, UnexpectedFieldTypeError, MissingOnValueCheckError, FieldAlreadyExistsError,
  InvalidFieldNamePartError, FieldExistsAsNonTerminalError, RichTextFieldReadError, ExceededMaxLengthError, InvalidMaxLengthError,
};
