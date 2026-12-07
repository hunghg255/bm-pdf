'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const upstream = require('pdf-lib');
const native = require('..');

// pdf-lib 1.17.1 is compiled to ES5, so its error instances are plain Error
// objects. Native errors are real subclasses; messages and String() must match.
async function outcome(run) {
  try { await run(); return 'ok'; } catch (error) { return { message: error.message, string: String(error), error }; }
}

async function compare(name, run, nativeClass) {
  const expected = await outcome(() => run(upstream));
  const actual = await outcome(() => run(native));
  assert.notEqual(expected, 'ok', `${name}: upstream did not throw`);
  assert.notEqual(actual, 'ok', `${name}: native did not throw`);
  assert.equal(actual.message, expected.message, name);
  assert.equal(actual.string, expected.string, name);
  if (nativeClass) assert.ok(actual.error instanceof native[nativeClass], `${name}: expected ${nativeClass}`);
  assert.ok(actual.error instanceof Error);
}

const encryptedPdf = () => {
  const header = '%PDF-1.7\n';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>', '<< /Filter /Standard /V 1 /R 2 /O <00> /U <00> /P -4 >>'];
  let body = header;
  const offsets = [];
  objects.forEach((object, index) => { offsets.push(body.length); body += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Encrypt 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
};

test('document-level errors match upstream messages and use real subclasses', async () => {
  await compare('encrypted load', L => L.PDFDocument.load(encryptedPdf()), 'EncryptedPDFError');
  await compare('remove from empty', async L => (await L.PDFDocument.create()).removePage(0), 'RemovePageFromEmptyDocumentError');
  await compare('foreign page', async L => { const a = await L.PDFDocument.create(); const b = await L.PDFDocument.create(); a.addPage(b.addPage()); }, 'ForeignPageError');
  await compare('foreign insert', async L => { const a = await L.PDFDocument.create(); const b = await L.PDFDocument.create(); a.insertPage(0, b.addPage()); }, 'ForeignPageError');
  await compare('missing fontkit', async L => (await L.PDFDocument.create()).embedFont(new Uint8Array([0, 1, 0, 0, 1, 2, 3])), 'FontkitNotRegisteredError');
  await compare('mismatched embed contexts', async L => {
    const [a, b, c] = await Promise.all([L.PDFDocument.create(), L.PDFDocument.create(), L.PDFDocument.create()]);
    a.addPage(); b.addPage();
    await c.embedPages([a.getPage(0), b.getPage(0)]);
  }, 'PageEmbeddingMismatchedContextError');
});

test('form lookup, naming and max-length errors match upstream messages', async () => {
  const form = async L => (await L.PDFDocument.create()).getForm();
  await compare('no such field', async L => (await form(L)).getField('missing'), 'NoSuchFieldError');
  for (const getter of ['getCheckBox', 'getDropdown', 'getOptionList', 'getRadioGroup', 'getButton', 'getSignature']) {
    await compare(`wrong type ${getter}`, async L => { const f = await form(L); f.createTextField('a'); f[getter]('a'); }, 'UnexpectedFieldTypeError');
  }
  await compare('wrong type text', async L => { const f = await form(L); f.createCheckBox('a'); f.getTextField('a'); }, 'UnexpectedFieldTypeError');
  const conflicts = [
    [['a'], 'a'],
    [['a.b'], 'a'],
    [['a'], 'a.b'],
    [['x.y'], 'x.y.z'],
    [['x.y.z'], 'x.y'],
    [['p.q', 'p.r'], 'p.r'],
  ];
  for (const [existing, created] of conflicts) {
    await compare(`conflict ${existing} -> ${created}`, async L => { const f = await form(L); for (const name of existing) f.createTextField(name); f.createDropdown(created); }, 'FieldAlreadyExistsError');
  }
  for (const name of ['', 'a..b', '.a', 'a.']) {
    await compare(`invalid name ${JSON.stringify(name)}`, async L => (await form(L)).createTextField(name));
  }
  await compare('exceeded max length', async L => { const t = (await form(L)).createTextField('f.t'); t.setMaxLength(2); t.setText('abc'); }, 'ExceededMaxLengthError');
  await compare('exceeded max length (surrogates count as UTF-16)', async L => { const t = (await form(L)).createTextField('t'); t.setMaxLength(3); t.setText('😀😀'); }, 'ExceededMaxLengthError');
  await compare('invalid max length', async L => { const t = (await form(L)).createTextField('t'); t.setText('abcd'); t.setMaxLength(2); }, 'InvalidMaxLengthError');
  for (const L of [upstream, native]) {
    const t = (await form(L)).createTextField('ok');
    t.setText('abcd');
    t.setMaxLength(4);
    t.setText('wxyz');
    t.setText(undefined);
    t.setMaxLength(0);
    assert.equal(t.getMaxLength(), 0);
  }
});

test('exported upstream error classes construct upstream messages', () => {
  const pos = { line: 3, column: 7, offset: 42 };
  const cases = [
    ['ReparseError', ['PDFParser', 'parseDocument']],
    ['MissingCatalogError', [upstream.PDFRef.of(4)], [native.PDFRef.of(4)]],
    ['MissingCatalogError', []],
    ['MissingPageContentsEmbeddingError', []],
    ['UnrecognizedStreamTypeError', [{ name: 'Weird', contructor: { name: 'Typo' } }]],
    ['UnrecognizedStreamTypeError', [{ name: 'Named' }]],
    ['UnrecognizedStreamTypeError', ['raw']],
    ['PageEmbeddingMismatchedContextError', []],
    ['InvalidPDFDateStringError', ['D:bad']],
    ['InvalidTargetIndexError', [5, 3]],
    ['CorruptPageTreeError', [2, 'insertLeafNode']],
    ['IndexOutOfBoundsError', [9, 0, 4]],
    ['InvalidAcroFieldValueError', []],
    ['MultiSelectValueError', []],
    ['MissingDAEntryError', ['field']],
    ['MissingTfOperatorError', ['field']],
    ['NumberParsingError', [pos, '1.2.3']],
    ['PDFParsingError', [pos, 'details']],
    ['NextByteAssertionError', [pos, 10, 13]],
    ['PDFObjectParsingError', [pos, 99]],
    ['PDFInvalidObjectParsingError', [pos]],
    ['PDFStreamParsingError', [pos]],
    ['UnbalancedParenthesisError', [pos]],
    ['StalledParserError', [pos]],
    ['MissingPDFHeaderError', [pos]],
    ['MissingKeywordError', [pos, [101, 110, 100, 111, 98, 106]]],
    ['EncryptedPDFError', []],
    ['FontkitNotRegisteredError', []],
    ['ForeignPageError', []],
    ['RemovePageFromEmptyDocumentError', []],
    ['NoSuchFieldError', ['name']],
    ['UnexpectedFieldTypeError', ['name', upstream.PDFTextField, 'raw'], ['name', native.PDFTextField, 'raw']],
    ['UnexpectedFieldTypeError', ['name', undefined, undefined]],
    ['MissingOnValueCheckError', ['On']],
    ['FieldAlreadyExistsError', ['name']],
    ['InvalidFieldNamePartError', ['']],
    ['FieldExistsAsNonTerminalError', ['name']],
    ['RichTextFieldReadError', ['name']],
    ['CombedTextLayoutError', [5, 3]],
    ['ExceededMaxLengthError', [5, 3, 'name']],
    ['InvalidMaxLengthError', [5, 3, 'name']],
  ];
  for (const [name, upstreamArgs, nativeArgs = upstreamArgs] of cases) {
    const expected = new upstream[name](...upstreamArgs);
    const actual = new native[name](...nativeArgs);
    assert.equal(actual.message, expected.message, name);
    assert.equal(String(actual), String(expected), name);
    assert.ok(actual instanceof native[name] && actual instanceof Error, name);
  }
  for (const name of ['NextByteAssertionError', 'PDFObjectParsingError', 'PDFInvalidObjectParsingError', 'PDFStreamParsingError', 'UnbalancedParenthesisError', 'StalledParserError', 'MissingPDFHeaderError', 'MissingKeywordError']) {
    assert.ok(native[name].prototype instanceof native.PDFParsingError, name);
  }
});

test('native failures reach callers with readable messages, their code and pdf-lib error classes', async () => {
  const library = require('..');
  const { humanize } = require('../lib/native/errors.js');
  assert.equal(humanize('InvalidXrefStream'), 'Invalid xref stream');
  assert.equal(humanize('MissingDAEntry'), 'Missing DA entry');

  await assert.rejects(library.PDFDocument.load(new Uint8Array([1, 2, 3])), error =>
    error.code === 'InvalidPdfHeader' && error.message === 'Not a PDF file: no %PDF- header was found (InvalidPdfHeader)' && error.stack.startsWith(`Error: ${error.message}\n`));

  const doc = await library.PDFDocument.create();
  const field = doc.getForm().createTextField('person.name');
  assert.throws(() => field.setFontSize(12), error =>
    error instanceof library.MissingDAEntryError && error.code === 'MissingDAEntry' && error.message === 'No /DA (default appearance) entry found for field: person.name');

  const page = doc.addPage();
  const helvetica = await doc.embedFont(library.StandardFonts.Helvetica);
  assert.throws(() => page.drawText('ư', { font: helvetica }), error => error.code === 'CharacterNotInWinAnsi' && /WinAnsi/.test(error.message));
  await assert.rejects(doc.embedPng(new Uint8Array(16)), error => typeof error.code === 'string' && error.message.endsWith(`(${error.code})`) && error.message !== error.code);
});
