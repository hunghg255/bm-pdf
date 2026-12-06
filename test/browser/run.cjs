'use strict';
// Browser end-to-end test: serves dist/ and runs test/browser/scenario.mjs in
// headless browsers through Playwright, then validates the PDFs it produced
// with pdf-lib (and poppler's pdftotext when installed).
//   npm run build:wasm && npm run build:browser && npm run test:browser
// BM_PDF_BROWSERS=chromium,firefox,webkit selects engines (default chromium).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { readFileSync, existsSync, writeFileSync, mkdirSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const upstream = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const { makePng } = require('../image-fixtures.cjs');

const root = path.join(__dirname, '..', '..');
const routes = {
  '/dist/': path.join(root, 'dist'),
  '/test/browser/': __dirname,
  '/fontkit/': path.join(root, 'node_modules', '@pdf-lib', 'fontkit', 'dist'),
};
const types = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.map': 'application/json' };

function serve() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/') { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<!doctype html><meta charset="utf-8"><script src="/fontkit/fontkit.umd.min.js"></script>'); return; }
    for (const [prefix, directory] of Object.entries(routes)) {
      if (!url.pathname.startsWith(prefix)) continue;
      const file = path.normalize(path.join(directory, url.pathname.slice(prefix.length)));
      if (!file.startsWith(directory) || !existsSync(file)) break;
      response.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
      response.end(readFileSync(file));
      return;
    }
    response.writeHead(404); response.end();
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const inputs = {
  fontBase64: readFileSync(path.join(root, 'test', 'fixtures', 'fonts', 'Ubuntu-R.ttf')).toString('base64'),
  pngBase64: makePng({ width: 9, height: 7, color: 6 }).toString('base64'),
  jpgBase64: readFileSync(path.join(root, 'test', 'fixtures', 'rgb.jpg.b64'), 'utf8').trim(),
};

function pdftotext(bytes, name) {
  const probe = spawnSync('pdftotext', ['-v']);
  if (probe.error) return undefined;
  const out = path.join(root, 'test-output');
  mkdirSync(out, { recursive: true });
  const file = path.join(out, name);
  writeFileSync(file, bytes);
  const result = spawnSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

const engines = (process.env.BM_PDF_BROWSERS || 'chromium').split(',').map(name => name.trim()).filter(Boolean);
for (const engine of engines) {
  test(`public API works end to end in ${engine} through WebAssembly`, async () => {
    assert.ok(existsSync(path.join(root, 'dist', 'bm-pdf.browser.min.mjs')), 'run npm run build:browser first');
    const playwright = require('playwright');
    const server = await serve();
    const browser = await playwright[engine].launch();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(String(error)));
      await page.goto(`http://127.0.0.1:${server.address().port}/`);
      const result = await page.evaluate(async input => (await import('/test/browser/scenario.mjs')).scenario(input), inputs);
      assert.deepEqual(errors, []);
      const { observations } = result;
      const [first, second, third] = [result.first, result.second, result.third].map(text => Buffer.from(text, 'base64'));

      const reference = await upstream.PDFDocument.create();
      reference.registerFontkit(fontkit);
      const font = await reference.embedFont(Buffer.from(inputs.fontBase64, 'base64'), { subset: true });
      const helvetica = await reference.embedFont(upstream.StandardFonts.Helvetica);
      assert.deepEqual(observations.widths, [helvetica.widthOfTextAtSize('Hello', 24), font.widthOfTextAtSize('café', 18), font.heightAtSize(18)]);
      assert.equal(observations.base64Matches, true);
      assert.equal(observations.compression.compressed, observations.compression.explicit, 'save() compresses by default in the browser');
      assert.ok(observations.compression.compressed * 3 < observations.compression.plain, JSON.stringify(observations.compression));
      assert.deepEqual(observations.loaded, { pages: 1, title: 'Browser WASM test', author: 'bm-pdf', fields: ['person.agree', 'person.color', 'person.name', 'person.size'], text: 'Ada Lovelace' });

      const parsedFirst = await upstream.PDFDocument.load(first);
      const form = parsedFirst.getForm();
      assert.equal(form.getTextField('person.name').getText(), 'Ada Lovelace');
      assert.equal(form.getCheckBox('person.agree').isChecked(), true);
      assert.deepEqual(form.getDropdown('person.color').getSelected(), ['Green']);
      assert.equal(form.getRadioGroup('person.size').getSelected(), 'L');
      assert.equal(parsedFirst.getTitle(), 'Browser WASM test');
      assert.equal(parsedFirst.getKeywords(), 'wasm browser');

      const parsedSecond = await upstream.PDFDocument.load(second);
      assert.equal(parsedSecond.getPageCount(), 3);
      assert.equal(parsedSecond.getForm().getTextField('person.name').getText(), 'Grace Hopper');
      const parsedThird = await upstream.PDFDocument.load(third);
      assert.equal(parsedThird.getForm().getFields().length, 0);

      const text = pdftotext(first, `browser-${engine}-first.pdf`);
      if (text !== undefined) {
        assert.match(text, /Hello from the browser/);
        assert.match(text, /Unicode custom font: Ünïcödé café/);
        assert.match(text, /Wrapped text/);
        const edited = pdftotext(second, `browser-${engine}-second.pdf`);
        assert.match(edited, /Edited after load/);
        assert.match(edited, /copied page/);
        pdftotext(third, `browser-${engine}-flattened.pdf`);
      }
    } finally {
      await browser.close();
      server.close();
    }
  });

  test(`low-level modules load on demand in ${engine}`, async () => {
    const playwright = require('playwright');
    const server = await serve();
    const browser = await playwright[engine].launch();
    try {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(String(error)));
      const requested = [];
      page.on('request', request => requested.push(new URL(request.url()).pathname));
      await page.goto(`http://127.0.0.1:${server.address().port}/`);
      const lowLevelRequests = () => requested.filter(file => /\/chunks\/low-level\./.test(file));
      await page.evaluate(async () => { const lib = await import('/dist/bm-pdf.browser.min.mjs'); await lib.default(); const doc = await lib.PDFDocument.create(); doc.addPage().drawText('core only'); await doc.save(); });
      assert.deepEqual(lowLevelRequests(), [], 'the document API does not fetch the low-level chunk');
      const result = await page.evaluate(async () => (await import('/test/browser/scenario.mjs')).lowLevelScenario());
      assert.deepEqual(errors, []);
      assert.match(result.before.parser, /PDFParser is part of the low-level pdf-lib API.*loadLowLevel\(\)/);
      assert.equal(result.before.embedder, 'LowLevelApiNotLoadedError');
      assert.equal(result.before.acroField, 'LowLevelApiNotLoadedError');
      assert.equal(result.before.nodeIsDict, true);
      assert.deepEqual(result.after, { sameNamespace: true, parser: 'function', pageLeaf: true, acroField: true, viaInit: true });
      assert.equal(lowLevelRequests().length, 1);
      const parsed = await upstream.PDFDocument.load(Buffer.from(result.saved, 'base64'));
      const annots = parsed.getPage(0).node.Annots();
      assert.equal(annots.size(), 2); // the link and the text field's widget
      assert.equal(parsed.getForm().getTextField('lazy.name').getName(), 'lazy.name');
    } finally {
      await browser.close();
      server.close();
    }
  });
}
