// Runs in the browser page. Exercises the public API end to end through the
// WebAssembly build and returns the produced PDFs (base64) plus observations.
export async function scenario({ fontBase64, pngBase64, jpgBase64 }) {
  const lib = await import('/dist/bm-pdf.browser.min.mjs');
  const api = await lib.default();
  const { PDFDocument, StandardFonts, rgb, degrees, grayscale, cmyk, BlendMode, LineCapStyle } = lib;
  if (api.PDFDocument !== PDFDocument) throw new Error('live bindings were not filled');
  const bytes = base64 => Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const toBase64 = data => { let s = ''; for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode(...data.subarray(i, i + 0x8000)); return btoa(s); };
  const observations = {};

  const doc = await PDFDocument.create();
  doc.registerFontkit(globalThis.fontkit);
  const helvetica = await doc.embedFont(StandardFonts.Helvetica);
  const custom = await doc.embedFont(bytes(fontBase64), { subset: true });
  const png = await doc.embedPng(bytes(pngBase64));
  const jpg = await doc.embedJpg(bytes(jpgBase64));
  const page = doc.addPage([612, 792]);
  page.drawText('Hello from the browser', { x: 50, y: 740, font: helvetica, size: 24, color: rgb(0, 0.4, 0.7) });
  page.drawText('Unicode custom font: Ünïcödé café', { x: 50, y: 700, font: custom, size: 18 });
  page.drawText('Wrapped text that is long enough to need several lines inside a narrow box', { x: 50, y: 660, font: helvetica, size: 12, maxWidth: 200, lineHeight: 14 });
  page.drawRectangle({ x: 50, y: 450, width: 120, height: 80, color: grayscale(0.8), borderColor: cmyk(0, 1, 1, 0), borderWidth: 3, rotate: degrees(10), opacity: 0.7, blendMode: BlendMode.Multiply });
  page.drawEllipse({ x: 300, y: 500, xScale: 60, yScale: 30, color: rgb(1, 0.8, 0) });
  page.drawLine({ start: { x: 50, y: 420 }, end: { x: 500, y: 420 }, thickness: 2, dashArray: [6, 3], lineCap: LineCapStyle.Round });
  page.drawSvgPath('M 0 0 L 50 50 Q 100 0 150 50 Z', { x: 400, y: 600, borderColor: rgb(0, 0, 1), borderWidth: 2 });
  page.drawImage(png, { x: 50, y: 250, width: 90, height: 70 });
  page.drawImage(jpg, { x: 200, y: 250, width: 90, height: 70 });
  observations.widths = [helvetica.widthOfTextAtSize('Hello', 24), custom.widthOfTextAtSize('café', 18), custom.heightAtSize(18)];

  const form = doc.getForm();
  const name = form.createTextField('person.name');
  name.setText('Ada Lovelace');
  name.addToPage(page, { x: 50, y: 150, width: 200, height: 24 });
  const agree = form.createCheckBox('person.agree');
  agree.addToPage(page, { x: 270, y: 150, width: 20, height: 20 });
  agree.check();
  const color = form.createDropdown('person.color');
  color.addOptions(['Red', 'Green', 'Blue']);
  color.select('Green');
  color.addToPage(page, { x: 320, y: 150, width: 100, height: 24 });
  const size = form.createRadioGroup('person.size');
  size.addOptionToPage('S', page, { x: 450, y: 150, width: 16, height: 16 });
  size.addOptionToPage('L', page, { x: 480, y: 150, width: 16, height: 16 });
  size.select('L');

  doc.setTitle('Browser WASM test', { showInWindowTitleBar: true });
  doc.setAuthor('bm-pdf');
  doc.setKeywords(['wasm', 'browser']);
  doc.setLanguage('en-US');
  await doc.attach(new TextEncoder().encode('attached text'), 'note.txt', { mimeType: 'text/plain', description: 'A note' });
  const first = await doc.save();
  observations.base64Matches = (await doc.saveAsBase64()).length > 0;

  const loaded = await PDFDocument.load(first);
  observations.loaded = { pages: loaded.getPageCount(), title: loaded.getTitle(), author: loaded.getAuthor(), fields: loaded.getForm().getFields().map(f => f.getName()).sort(), text: loaded.getForm().getTextField('person.name').getText() };
  loaded.getForm().getTextField('person.name').setText('Grace Hopper');
  loaded.getPage(0).drawText('Edited after load', { x: 50, y: 100, size: 14 });
  const copySource = await PDFDocument.create();
  copySource.addPage([200, 200]).drawText('copied page', { x: 20, y: 100 });
  const [copied] = await loaded.copyPages(copySource, [0]);
  loaded.addPage(copied);
  const [embedded] = await loaded.embedPdf(first, [0]);
  loaded.addPage([300, 400]).drawPage(embedded, { x: 10, y: 10, xScale: 0.4, yScale: 0.4 });
  const flattened = await PDFDocument.load(first);
  flattened.getForm().flatten();
  // Drawn content is compressed by default in the browser build.
  const text = await PDFDocument.create();
  const textPage = text.addPage();
  for (let line = 0; line < 40; line++) textPage.drawText(`Line ${line} of text that repeats to show compression`, { x: 20, y: 760 - line * 18, size: 12 });
  const compressedBytes = await text.save();
  const plainBytes = await text.save({ compress: false });
  observations.compression = { compressed: compressedBytes.length, plain: plainBytes.length, explicit: (await text.save({ compress: true })).length };
  const second = await loaded.save({ updateFieldAppearances: true });
  const third = await flattened.save();
  return { first: toBase64(first), second: toBase64(second), third: toBase64(third), observations };
}

// Low-level API loading: before loadLowLevel() the document API and the
// object API that is part of the core (context.obj, register, page.node as a
// plain dictionary) work, and low-level exports throw a clear error; after
// it, pdf-lib's classes are there.
export async function lowLevelScenario() {
  const lib = await import('/dist/bm-pdf.browser.min.mjs');
  await lib.default();
  const { PDFDocument, PDFName, PDFString, PDFDict } = lib;
  const before = {};
  try { new lib.PDFParser(); before.parser = 'no error'; } catch (error) { before.parser = error.message; }
  try { lib.PngEmbedder.for(new Uint8Array(1)); before.embedder = 'no error'; } catch (error) { before.embedder = error.name; }
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  before.nodeIsDict = page.node instanceof PDFDict;
  const link = doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [10, 10, 100, 30], A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com/') } }));
  page.node.set(PDFName.of('Annots'), doc.context.obj([link]));
  doc.context.register(doc.context.flateStream('BT /F1 12 Tf ET'));
  const field = doc.getForm().createTextField('lazy.name');
  field.addToPage(page, { x: 10, y: 50, width: 100, height: 20 });
  try { field.acroField; before.acroField = 'no error'; } catch (error) { before.acroField = error.name; }
  const saved = await doc.save();

  const api = await lib.loadLowLevel();
  const after = {
    sameNamespace: api.PDFDocument === PDFDocument,
    parser: typeof lib.PDFParser,
    pageLeaf: (await PDFDocument.load(saved)).getPage(0).node instanceof lib.PDFPageLeaf,
    acroField: (await PDFDocument.load(saved)).getForm().getTextField('lazy.name').acroField instanceof lib.PDFAcroText,
    viaInit: (await lib.default(undefined, { lowLevel: true })) === api,
  };
  let s = '';
  for (let i = 0; i < saved.length; i += 0x8000) s += String.fromCharCode(...saved.subarray(i, i + 0x8000));
  return { before, after, saved: btoa(s) };
}
