'use strict';
// One iteration of the memory soak (bench/soak.cjs, test/soak.test.cjs).
const fs = require('node:fs');
const path = require('node:path');
const fontkit = require('@pdf-lib/fontkit');
const { PDFDocument, StandardFonts, PDFTextField } = require('..');

const cache = new Map();
function asset(assets, file) {
  if (!cache.has(file)) cache.set(file, fs.readFileSync(path.join(assets, file)));
  return cache.get(file);
}

async function soakIteration(assets, index) {
  const loaded = await PDFDocument.load(asset(assets, 'pdfs/normal.pdf'));
  const helvetica = await loaded.embedFont(StandardFonts.Helvetica);
  loaded.getPage(0).drawText(`iteration ${index}`, { x: 50, y: 50, font: helvetica });
  await loaded.save();

  const created = await PDFDocument.create();
  created.registerFontkit(fontkit);
  const font = await created.embedFont(asset(assets, 'fonts/ubuntu/Ubuntu-R.ttf'), { subset: true });
  const page = created.addPage();
  page.drawText(`Ünïcödé ${index}`, { font, x: 20, y: 700 });
  const image = await created.embedPng(asset(assets, 'images/minions_banana_alpha.png'));
  page.drawImage(image, { x: 10, y: 10, width: 50, height: 50 });
  const [copied] = await created.copyPages(loaded, [0]);
  created.addPage(copied);
  await created.save({ compress: index % 2 === 0 });

  const filled = await PDFDocument.load(asset(assets, 'pdfs/fancy_fields.pdf'));
  const form = filled.getForm();
  for (const field of form.getFields()) if (field instanceof PDFTextField) field.setText(`value ${index}`);
  if (index % 3 === 0) form.flatten();
  await filled.save();
}

module.exports = { soakIteration };
