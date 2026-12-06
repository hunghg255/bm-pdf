// Playground and documentation examples. Each `code` is the body of an async
// function that receives:
//   PDFLib  - the library namespace (bm-pdf, or pdf-lib in comparison runs)
//   fontkit - @pdf-lib/fontkit
//   asset(name)    - bytes of a sample file (see site/samples)
//   upload()       - bytes of the PDF opened with "Open PDF…" (or a sample)
//   log(...values) - writes to the output console
// and returns the PDF bytes (or a PDFDocument, which the playground saves).
// The same code runs unchanged against pdf-lib: bm-pdf has its API.

export const examples = [
  {
    id: 'create',
    title: 'Create a document',
    summary: 'A new document with a page of text in a standard font.',
    code: `const { PDFDocument, StandardFonts, rgb } = PDFLib;

const pdfDoc = await PDFDocument.create();
const timesRomanFont = await pdfDoc.embedFont(StandardFonts.TimesRoman);

const page = pdfDoc.addPage();
const { width, height } = page.getSize();
const fontSize = 30;
page.drawText('Creating PDFs in JavaScript is awesome!', {
  x: 50,
  y: height - 4 * fontSize,
  size: fontSize,
  font: timesRomanFont,
  color: rgb(0, 0.53, 0.71),
});

return await pdfDoc.save();
`,
  },
  {
    id: 'modify',
    title: 'Modify a document',
    summary: 'Load an existing PDF and draw rotated text over its first page.',
    code: `const { PDFDocument, StandardFonts, rgb, degrees } = PDFLib;

// "Open PDF…" replaces the sample with your own file.
const pdfDoc = await PDFDocument.load(await upload());
const helveticaFont = await pdfDoc.embedFont(StandardFonts.Helvetica);

const firstPage = pdfDoc.getPages()[0];
const { width, height } = firstPage.getSize();
firstPage.drawText('This text was added with JavaScript!', {
  x: 5,
  y: height / 2 + 300,
  size: 50,
  font: helveticaFont,
  color: rgb(0.95, 0.1, 0.1),
  rotate: degrees(-45),
});

log('pages:', pdfDoc.getPageCount(), 'size:', width, 'x', height);
return await pdfDoc.save();
`,
  },
  {
    id: 'create-form',
    title: 'Create a form',
    summary: 'Text fields, a checkbox, radio buttons, a dropdown and an option list.',
    code: `const { PDFDocument, rgb } = PDFLib;

const pdfDoc = await PDFDocument.create();
const page = pdfDoc.addPage([550, 750]);
const form = pdfDoc.getForm();

page.drawText('Enter your favorite superhero:', { x: 50, y: 700, size: 20 });
const superheroField = form.createTextField('favorite.superhero');
superheroField.setText('One Punch Man');
superheroField.addToPage(page, { x: 55, y: 640 });

page.drawText('Select your favorite rocket:', { x: 50, y: 600, size: 20 });
page.drawText('Falcon Heavy', { x: 120, y: 560, size: 18 });
page.drawText('Saturn IV', { x: 120, y: 500, size: 18 });
page.drawText('Delta IV Heavy', { x: 340, y: 560, size: 18 });
page.drawText('Space Launch System', { x: 340, y: 500, size: 18 });
const rocketField = form.createRadioGroup('favorite.rocket');
rocketField.addOptionToPage('Falcon Heavy', page, { x: 55, y: 540 });
rocketField.addOptionToPage('Saturn IV', page, { x: 55, y: 480 });
rocketField.addOptionToPage('Delta IV Heavy', page, { x: 275, y: 540 });
rocketField.addOptionToPage('Space Launch System', page, { x: 275, y: 480 });
rocketField.select('Saturn IV');

page.drawText('Select your favorite gundams:', { x: 50, y: 440, size: 20 });
page.drawText('Exia', { x: 120, y: 400, size: 18 });
page.drawText('Kyrios', { x: 120, y: 340, size: 18 });
page.drawText('Virtue', { x: 340, y: 400, size: 18 });
page.drawText('Dynames', { x: 340, y: 340, size: 18 });
for (const [name, x, y, checked] of [['exia', 55, 380, true], ['kyrios', 55, 320, false], ['virtue', 275, 380, false], ['dynames', 275, 320, true]]) {
  const checkBox = form.createCheckBox('gundam.' + name);
  checkBox.addToPage(page, { x, y, width: 25, height: 25 });
  if (checked) checkBox.check();
}

page.drawText('Select your favorite planet*:', { x: 50, y: 280, size: 20 });
const planetsField = form.createDropdown('favorite.planet');
planetsField.addOptions(['Venus', 'Earth', 'Mars', 'Pluto']);
planetsField.select('Pluto');
planetsField.addToPage(page, { x: 55, y: 220 });

page.drawText('Select your favorite person:', { x: 50, y: 180, size: 18 });
const personField = form.createOptionList('favorite.person');
personField.addOptions(['Julius Caesar', 'Ada Lovelace', 'Cleopatra', 'Aaron Burr', 'Mark Antony']);
personField.select('Ada Lovelace');
personField.addToPage(page, { x: 55, y: 70, borderColor: rgb(0, 0, 0) });

page.drawText('* Pluto should be a planet too!', { x: 15, y: 15, size: 15 });

return await pdfDoc.save();
`,
  },
  {
    id: 'fill-form',
    title: 'Fill a form',
    summary: 'Find fields by name, list them and fill them in.',
    code: `const { PDFDocument } = PDFLib;

const pdfDoc = await PDFDocument.load(await asset('form.pdf'));
const form = pdfDoc.getForm();

for (const field of form.getFields()) {
  log(field.constructor.name, field.getName());
}

form.getTextField('applicant.name').setText('Ada Lovelace');
form.getTextField('applicant.email').setText('ada@example.com');
form.getTextField('applicant.notes').setText('Analytical Engine programmer.\\nFirst published algorithm, 1843.');
form.getCheckBox('applicant.subscribe').check();
form.getRadioGroup('applicant.plan').select('Team');
form.getDropdown('applicant.country').select('United Kingdom');

return await pdfDoc.save();
`,
  },
  {
    id: 'flatten-form',
    title: 'Flatten a form',
    summary: 'Fill a form, then turn its fields into static page content.',
    code: `const { PDFDocument } = PDFLib;

const pdfDoc = await PDFDocument.load(await asset('form.pdf'));
const form = pdfDoc.getForm();
form.getTextField('applicant.name').setText('Grace Hopper');
form.getTextField('applicant.email').setText('grace@example.com');
form.getCheckBox('applicant.subscribe').check();
form.getRadioGroup('applicant.plan').select('Personal');

form.flatten();
log('fields left after flatten:', form.getFields().length);

return await pdfDoc.save();
`,
  },
  {
    id: 'copy-pages',
    title: 'Copy pages',
    summary: 'Copy pages from two documents into a new one.',
    code: `const { PDFDocument } = PDFLib;

const firstDonorPdfDoc = await PDFDocument.load(await asset('sample.pdf'));
const secondDonorPdfDoc = await PDFDocument.load(await asset('form.pdf'));

const pdfDoc = await PDFDocument.create();
const [firstDonorPage] = await pdfDoc.copyPages(firstDonorPdfDoc, [0]);
const [secondDonorPage] = await pdfDoc.copyPages(secondDonorPdfDoc, [0]);

pdfDoc.addPage(firstDonorPage);
pdfDoc.insertPage(0, secondDonorPage);

// Every page of the sample, in reverse order:
const indices = firstDonorPdfDoc.getPageIndices().reverse();
for (const page of await pdfDoc.copyPages(firstDonorPdfDoc, indices)) pdfDoc.addPage(page);

log('pages:', pdfDoc.getPageCount());
return await pdfDoc.save();
`,
  },
  {
    id: 'embed-png-jpg',
    title: 'Embed PNG and JPEG images',
    summary: 'Draw a JPEG and a PNG with transparency, scaled.',
    code: `const { PDFDocument } = PDFLib;

const pdfDoc = await PDFDocument.create();
const jpgImage = await pdfDoc.embedJpg(await asset('photo.jpg'));
const pngImage = await pdfDoc.embedPng(await asset('badge.png'));

const jpgDims = jpgImage.scale(0.5);
const pngDims = pngImage.scale(0.5);

const page = pdfDoc.addPage();
page.drawImage(jpgImage, {
  x: page.getWidth() / 2 - jpgDims.width / 2,
  y: page.getHeight() / 2 - jpgDims.height / 2 + 150,
  width: jpgDims.width,
  height: jpgDims.height,
});
page.drawImage(pngImage, {
  x: page.getWidth() / 2 - pngDims.width / 2 + 75,
  y: page.getHeight() / 2 - pngDims.height,
  width: pngDims.width,
  height: pngDims.height,
});

log('jpg', jpgImage.width, 'x', jpgImage.height, '- png', pngImage.width, 'x', pngImage.height);
return await pdfDoc.save();
`,
  },
  {
    id: 'embed-pdf-pages',
    title: 'Embed PDF pages',
    summary: 'Draw pages of another PDF, scaled and clipped, like images.',
    code: `const { PDFDocument } = PDFLib;

const source = await PDFDocument.load(await asset('sample.pdf'));
const pdfDoc = await PDFDocument.create();

const [whole] = await pdfDoc.embedPdf(source, [0]);
const top = await pdfDoc.embedPage(source.getPage(1), {
  left: 0, bottom: 500, right: 612, top: 792,
});

const page = pdfDoc.addPage();
const wholeDims = whole.scale(0.4);
const topDims = top.scale(0.6);

page.drawPage(whole, { ...wholeDims, x: 50, y: page.getHeight() - wholeDims.height - 50 });
page.drawPage(top, { ...topDims, x: 50, y: 80 });

return await pdfDoc.save();
`,
  },
  {
    id: 'custom-font',
    title: 'Embed a font',
    summary: 'Embed a TrueType font with fontkit, subset to the glyphs used.',
    code: `const { PDFDocument, rgb } = PDFLib;

const pdfDoc = await PDFDocument.create();
pdfDoc.registerFontkit(fontkit);
const ubuntuFont = await pdfDoc.embedFont(await asset('Ubuntu-R.ttf'), { subset: true });

const page = pdfDoc.addPage();
const text = 'Ubuntu Regular: Ünïcödé, Ελληνικά, кириллица, ‘quotes’ — 0123456789';
const fontSize = 18;
page.drawText(text, {
  x: 40,
  y: page.getHeight() - 80,
  size: fontSize,
  font: ubuntuFont,
  color: rgb(0, 0.53, 0.71),
  maxWidth: page.getWidth() - 80,
  lineHeight: 26,
});

log('width of text:', ubuntuFont.widthOfTextAtSize(text, fontSize).toFixed(2));
return await pdfDoc.save();
`,
  },
  {
    id: 'svg-paths',
    title: 'Draw SVG paths',
    summary: 'Draw SVG path data with fills, borders and scaling.',
    code: `const { PDFDocument, rgb } = PDFLib;

const svgPath =
  'M 0,20 L 100,160 Q 130,200 150,120 C 190,-40 200,200 300,150 L 400,90';

const pdfDoc = await PDFDocument.create();
const page = pdfDoc.addPage();
page.moveTo(100, page.getHeight() - 5);

page.moveDown(25);
page.drawText('Default');
page.drawSvgPath(svgPath);

page.moveDown(200);
page.drawText('Border');
page.drawSvgPath(svgPath, { borderColor: rgb(0, 1, 0), borderWidth: 5 });

page.moveDown(200);
page.drawText('Fill and border, scaled');
page.drawSvgPath(svgPath, { color: rgb(1, 0, 0), borderColor: rgb(0, 0, 1), borderWidth: 3, scale: 0.5 });

return await pdfDoc.save();
`,
  },
  {
    id: 'shapes',
    title: 'Shapes, colors and opacity',
    summary: 'Rectangles, ellipses, lines, dash patterns, blend modes, CMYK.',
    code: `const { PDFDocument, rgb, cmyk, grayscale, degrees, BlendMode, LineCapStyle } = PDFLib;

const pdfDoc = await PDFDocument.create();
const page = pdfDoc.addPage([600, 400]);

page.drawRectangle({ x: 40, y: 220, width: 160, height: 120, color: rgb(0.85, 0.25, 0.17) });
page.drawRectangle({ x: 110, y: 180, width: 160, height: 120, color: cmyk(1, 0, 0, 0), opacity: 0.6, blendMode: BlendMode.Multiply });
page.drawRectangle({ x: 330, y: 200, width: 120, height: 120, borderColor: grayscale(0.2), borderWidth: 4, rotate: degrees(15) });
page.drawEllipse({ x: 470, y: 120, xScale: 90, yScale: 50, color: rgb(1, 0.8, 0), borderColor: rgb(0, 0, 0), borderWidth: 2 });
page.drawCircle({ x: 120, y: 90, size: 50, color: rgb(0.2, 0.6, 0.3), opacity: 0.8 });
page.drawLine({ start: { x: 40, y: 30 }, end: { x: 560, y: 30 }, thickness: 4, dashArray: [12, 6], lineCap: LineCapStyle.Round, color: rgb(0.3, 0.3, 0.8) });

return await pdfDoc.save();
`,
  },
  {
    id: 'metadata',
    title: 'Document metadata',
    summary: 'Set the title, author, keywords and dates, and read them back.',
    code: `const { PDFDocument, StandardFonts } = PDFLib;

const pdfDoc = await PDFDocument.create();
const page = pdfDoc.addPage([500, 600]);
page.setFont(await pdfDoc.embedFont(StandardFonts.TimesRoman));
page.drawText('The Life of an Egg', { x: 60, y: 500, size: 50 });
page.drawText('An Epic Tale of Woe', { x: 125, y: 460, size: 25 });

pdfDoc.setTitle('🥚 The Life of an Egg 🍳', { showInWindowTitleBar: true });
pdfDoc.setAuthor('Humpty Dumpty');
pdfDoc.setSubject('📘 An Epic Tale of Woe 📖');
pdfDoc.setKeywords(['eggs', 'wall', 'fall', 'king', 'horses', 'men']);
pdfDoc.setProducer('PDF App 9000 🤖');
pdfDoc.setCreator('bm-pdf playground');
pdfDoc.setCreationDate(new Date('2018-06-24T01:58:37.228Z'));
pdfDoc.setModificationDate(new Date('2019-12-21T07:00:11.000Z'));

const reloaded = await PDFDocument.load(await pdfDoc.save(), { updateMetadata: false });
log('Title:', reloaded.getTitle());
log('Author:', reloaded.getAuthor());
log('Keywords:', reloaded.getKeywords());
log('Created:', reloaded.getCreationDate()?.toISOString());

return reloaded;
`,
  },
  {
    id: 'attachments',
    title: 'Add attachments',
    summary: 'Attach files (a JPEG and a CSV) to the document.',
    code: `const { PDFDocument } = PDFLib;

const pdfDoc = await PDFDocument.create();

await pdfDoc.attach(await asset('photo.jpg'), 'photo.jpg', {
  mimeType: 'image/jpeg',
  description: 'A sample photo',
  creationDate: new Date('2019/12/01'),
  modificationDate: new Date('2020/04/19'),
});

const csv = 'Type,Brightness\\nCirrus,4\\nCumulus,8\\n';
await pdfDoc.attach(new TextEncoder().encode(csv), 'clouds.csv', {
  mimeType: 'text/csv',
  description: 'Some cloud data',
});

pdfDoc.addPage().drawText('This PDF has two attachments.', { x: 135, y: 415 });
return await pdfDoc.save();
`,
  },
  {
    id: 'benchmark',
    title: 'Benchmark: 50 pages × 300 shapes',
    summary: 'A heavier drawing workload. Compare it with pdf-lib.',
    code: `const { PDFDocument, rgb } = PDFLib;

const pdfDoc = await PDFDocument.create();
for (let p = 0; p < 50; p++) {
  const page = pdfDoc.addPage([600, 800]);
  for (let i = 0; i < 100; i++) {
    const x = (i * 211 + p * 89) % 560, y = (i * 137 + p * 61) % 760;
    page.drawRectangle({ x, y, width: 30, height: 20, color: rgb((i % 10) / 10, 0.4, 0.6) });
    page.drawEllipse({ x: x + 15, y: y + 10, xScale: 12, yScale: 8, color: rgb(0.9, (i % 7) / 7, 0.2), opacity: 0.7 });
    page.drawLine({ start: { x, y }, end: { x: x + 40, y: y + 25 }, thickness: 1.5, color: rgb(0, 0, 0) });
  }
}

return await pdfDoc.save();
`,
  },
];
