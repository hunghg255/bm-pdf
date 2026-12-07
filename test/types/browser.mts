import init, { PDFDocument, loadLowLevel, PDFParser } from 'bm-pdf/browser';

export async function inBrowser(): Promise<number> {
  const library = await init(new URL('https://example.com/bm-pdf.wasm'));
  const document: PDFDocument = await library.PDFDocument.create();
  document.addPage();
  await init(undefined, { lowLevel: true });
  const lowLevel = await loadLowLevel();
  const parser: PDFParser = lowLevel.PDFParser.forBytesWithOptions(await document.save());
  await parser.parseDocument();
  return (await PDFDocument.create()).getPageCount() + document.getPageCount();
}
