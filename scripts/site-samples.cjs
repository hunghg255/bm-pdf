'use strict';
// Sample PDFs for the playground (site-out/samples), made with bm-pdf itself:
// sample.pdf - a three-page report; form.pdf - an application form whose field
// names the playground examples use.
const { PDFDocument, StandardFonts, rgb, grayscale } = require('..');

const ink = rgb(0.11, 0.1, 0.09);
const accent = rgb(0.78, 0.22, 0.12);
const muted = grayscale(0.45);

const paragraphs = [
  'Portable Document Format files describe pages as programs: text is placed with fonts at exact positions, shapes are paths that are filled or stroked, and images are drawn into rectangles. A file is a set of numbered objects plus a table that says where each object starts.',
  'Loading a document means reading that table and the objects it points to. bm-pdf reads objects lazily, when they are first used, and writes objects that did not change back exactly as they were. That is why large files load and save quickly.',
  'Editing adds new content streams to pages, new objects for fonts and images, and new fields to the form. Nothing that was already in the file has to be rewritten.',
];

async function samplePdf() {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.setTitle('bm-pdf sample report');
  doc.setAuthor('bm-pdf playground');
  const serif = await doc.embedFont(StandardFonts.TimesRoman);
  const serifBold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const sans = await doc.embedFont(StandardFonts.Helvetica);
  for (let number = 1; number <= 3; number++) {
    const page = doc.addPage([612, 792]);
    page.drawRectangle({ x: 0, y: 742, width: 612, height: 50, color: rgb(0.96, 0.95, 0.92) });
    page.drawText('SAMPLE REPORT', { x: 56, y: 762, size: 10, font: sans, color: muted });
    page.drawText(`Page ${number} of 3`, { x: 500, y: 762, size: 10, font: sans, color: muted });
    page.drawText(['How PDF files work', 'Loading and saving', 'Editing documents'][number - 1], { x: 56, y: 680, size: 30, font: serifBold, color: ink });
    page.drawLine({ start: { x: 56, y: 664 }, end: { x: 140, y: 664 }, thickness: 3, color: accent });
    let y = 630;
    for (const paragraph of paragraphs.slice(number - 1).concat(paragraphs.slice(0, number - 1))) {
      page.drawText(paragraph, { x: 56, y, size: 13, font: serif, color: ink, maxWidth: 500, lineHeight: 19 });
      const lines = Math.ceil(serif.widthOfTextAtSize(paragraph, 13) / 480);
      y -= lines * 19 + 18;
    }
    // A small bar chart, different on each page.
    const values = [3, 5, 2, 6, 4].map(value => ((value * number) % 7) + 1);
    page.drawText('Objects read per 1,000 (illustrative)', { x: 56, y: 250, size: 11, font: sans, color: muted });
    values.forEach((value, index) => {
      page.drawRectangle({ x: 56 + index * 70, y: 90, width: 46, height: value * 20, color: index === 3 ? accent : grayscale(0.7) });
      page.drawText(String(value), { x: 72 + index * 70, y: 96 + value * 20, size: 11, font: sans, color: ink });
    });
    page.drawLine({ start: { x: 50, y: 90 }, end: { x: 400, y: 90 }, thickness: 1, color: ink });
  }
  return doc.save();
}

async function formPdf() {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.setTitle('bm-pdf sample form');
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  page.drawText('Membership application', { x: 56, y: 720, size: 26, font: bold, color: ink });
  page.drawLine({ start: { x: 56, y: 706 }, end: { x: 140, y: 706 }, thickness: 3, color: accent });
  const label = (text, y) => page.drawText(text, { x: 56, y, size: 11, font: regular, color: muted });

  label('Full name', 670);
  form.createTextField('applicant.name').addToPage(page, { x: 56, y: 640, width: 500, height: 24, font: regular });
  label('Email', 615);
  form.createTextField('applicant.email').addToPage(page, { x: 56, y: 585, width: 500, height: 24, font: regular });
  label('Notes', 560);
  const notes = form.createTextField('applicant.notes');
  notes.enableMultiline();
  notes.addToPage(page, { x: 56, y: 480, width: 500, height: 74, font: regular });
  notes.setFontSize(11);

  label('Plan', 450);
  const plan = form.createRadioGroup('applicant.plan');
  ['Personal', 'Team', 'Enterprise'].forEach((option, index) => {
    plan.addOptionToPage(option, page, { x: 56 + index * 150, y: 420, width: 18, height: 18 });
    page.drawText(option, { x: 82 + index * 150, y: 424, size: 12, font: regular, color: ink });
  });

  label('Country', 390);
  const country = form.createDropdown('applicant.country');
  country.addOptions(['Australia', 'Canada', 'Germany', 'Japan', 'United Kingdom', 'United States', 'Vietnam']);
  country.addToPage(page, { x: 56, y: 360, width: 240, height: 24, font: regular });

  const subscribe = form.createCheckBox('applicant.subscribe');
  subscribe.addToPage(page, { x: 56, y: 320, width: 18, height: 18 });
  page.drawText('Send me the newsletter', { x: 82, y: 324, size: 12, font: regular, color: ink });
  return doc.save();
}

module.exports = { samplePdf, formPdf };
