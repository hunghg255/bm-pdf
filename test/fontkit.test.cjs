'use strict';
// Custom fonts with the real @pdf-lib/fontkit, against pdf-lib: every
// TrueType/OpenType font in pdf-lib's assets, subset and full, across
// scripts. Metrics, character sets and encodings must match pdf-lib's; with
// poppler installed, extracted text and rendered pixels must match too.
// Needs reference/pdf-lib (npm run fetch:references).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const upstream = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const native = require('..');

const fontsDirectory = path.join(__dirname, '..', 'reference', 'pdf-lib', 'assets', 'fonts');
const available = fs.existsSync(fontsDirectory);
const poppler = spawnSync('pdftotext', ['-v']).error === undefined && spawnSync('pdftoppm', ['-v']).error === undefined;

function fontFiles() {
  const files = [];
  (function walk(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) { if (!/Webfonts|Sources/.test(entry.name)) walk(file); } else if (/\.(ttf|otf)$/i.test(entry.name)) files.push(file);
    }
  })(fontsDirectory);
  return files.sort();
}

const texts = ['Hello, World! 0123456789', 'Ünïcödé café naïve – “quotes” …', 'AV To WA Ta ffi fl', 'Ελληνικά кириллица', '日本語のテキスト、漢字かな', 'Line one\nLine two'];
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-pdf-fontkit-'));

async function render(L, bytes, subset) {
  const document = await L.PDFDocument.create({ updateMetadata: false });
  document.registerFontkit(fontkit);
  const font = await document.embedFont(bytes, { subset });
  const characters = new Set(font.getCharacterSet());
  const result = { height: font.heightAtSize(12), sizeAtHeight: font.sizeAtHeight(20), characters: characters.size, widths: [], encodings: [] };
  const page = document.addPage([600, 420]);
  let y = 390;
  for (const text of texts) {
    if (![...text.replace(/\n/g, '')].every(character => characters.has(character.codePointAt(0)))) { result.widths.push(null); continue; }
    const line = text.split('\n')[0];
    result.widths.push(font.widthOfTextAtSize(line, 13));
    result.encodings.push(font.encodeText(line).toString());
    page.drawText(text, { x: 20, y, size: 16, font, lineHeight: 20 });
    y -= 60;
  }
  const form = document.getForm();
  const field = form.createTextField('name');
  field.addToPage(page, { x: 20, y: 10, width: 300, height: 30, font });
  field.setText([...'Field text 123'].filter(character => character === ' ' || characters.has(character.codePointAt(0))).join(''));
  field.updateAppearances(font);
  result.bytes = await document.save();
  return result;
}

function popplerOutputs(bytes, name) {
  const file = path.join(scratch, `${name}.pdf`);
  fs.writeFileSync(file, bytes);
  const text = spawnSync('pdftotext', ['-raw', file, '-'], { encoding: 'utf8' });
  spawnSync('pdftoppm', ['-r', '40', '-gray', '-singlefile', file, path.join(scratch, name)]);
  return { text: text.stdout, pixels: fs.readFileSync(path.join(scratch, `${name}.pgm`)) };
}

test('custom fonts through the real fontkit match pdf-lib: metrics, encodings, text and pixels', { skip: !available && 'needs reference/pdf-lib (npm run fetch:references)', timeout: 600000 }, async () => {
  const files = fontFiles();
  assert.ok(files.length >= 40, `found ${files.length} fonts`);
  let compared = 0;
  for (const file of files) {
    const bytes = fs.readFileSync(file);
    // The 16 MB CJK font is checked subset only: full embedding of it takes
    // seconds in pdf-lib and adds nothing the other full embeddings miss.
    for (const subset of /SourceHan/.test(file) ? [true] : [true, false]) {
      const label = `${path.relative(fontsDirectory, file)}${subset ? ' (subset)' : ''}`;
      const ours = await render(native, bytes, subset);
      const theirs = await render(upstream, bytes, subset);
      assert.deepEqual(ours.widths, theirs.widths, `${label}: widths`);
      assert.deepEqual(ours.encodings, theirs.encodings, `${label}: encodings`);
      assert.equal(ours.height, theirs.height, `${label}: heightAtSize`);
      assert.equal(ours.sizeAtHeight, theirs.sizeAtHeight, `${label}: sizeAtHeight`);
      assert.equal(ours.characters, theirs.characters, `${label}: character set`);
      assert.equal((await upstream.PDFDocument.load(ours.bytes)).getPageCount(), 1, `${label}: pdf-lib loads it`);
      if (poppler) {
        const a = popplerOutputs(ours.bytes, 'ours');
        const b = popplerOutputs(theirs.bytes, 'theirs');
        assert.equal(a.text, b.text, `${label}: extracted text`);
        assert.ok(a.pixels.equals(b.pixels), `${label}: rendered pixels`);
      }
      compared++;
    }
  }
  assert.ok(compared >= 80);
});
