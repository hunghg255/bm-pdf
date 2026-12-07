// Compiles against the published declarations (types/), as a TypeScript
// consumer of `bm-pdf` would: npm run test:types
import { PDFDocument, StandardFonts, rgb, degrees, PDFTextField, PDFName, PDFString, EncryptedPDFError, init } from 'bm-pdf';
import type { SaveOptions, LoadOptions, PDFPageDrawTextOptions } from 'bm-pdf';

export async function example(bytes: Uint8Array): Promise<Uint8Array> {
  await init();
  const load: LoadOptions = { ignoreEncryption: true, throwOnInvalidObject: false, capNumbers: true };
  const document = await PDFDocument.load(bytes, load);
  const font = await document.embedFont(StandardFonts.Helvetica);
  const page = document.getPage(0);
  const style: PDFPageDrawTextOptions = { x: 10, y: 10, size: 12, font, color: rgb(0, 0, 0), rotate: degrees(5) };
  page.drawText('Hello', style);
  const field: PDFTextField = document.getForm().createTextField('name');
  field.addToPage(page, { x: 10, y: 40 });
  field.setText('Ada');
  page.node.set(PDFName.of('Note'), PDFString.of('typed'));
  const save: SaveOptions = { useObjectStreams: false, compress: true };
  try {
    return await document.save(save);
  } catch (error) {
    if (error instanceof EncryptedPDFError) throw error;
    throw error;
  }
}
