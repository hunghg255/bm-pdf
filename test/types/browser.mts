import init, { PDFDocument } from 'bm-pdf/browser';

export async function inBrowser(): Promise<number> {
  const library = await init(new URL('https://example.com/bm-pdf.wasm'));
  const document: PDFDocument = await library.PDFDocument.create();
  document.addPage();
  return (await PDFDocument.create()).getPageCount() + document.getPageCount();
}
