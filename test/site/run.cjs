'use strict';
// Documentation site check: serves site-out/ and, in Chromium, opens every
// page and runs every playground example with bm-pdf and with pdf-lib. Each
// run must succeed without page errors, and both PDFs must load in pdf-lib
// with the same page count.
//   npm run build:wasm && npm run build:browser && npm run build:site && npm run test:site
// BM_PDF_SITE_SCREENSHOTS=dir saves a screenshot of each page there.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const upstream = require('pdf-lib');

const root = path.join(__dirname, '..', '..');
const out = path.join(root, 'site-out');
const types = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg' };

function serve() {
  const server = http.createServer((request, response) => {
    let pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (pathname.endsWith('/')) pathname += 'index.html';
    const file = path.normalize(path.join(out, pathname));
    if (!file.startsWith(out) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
    response.end(fs.readFileSync(file));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('documentation site pages load and every playground example runs with both libraries', async () => {
  assert.ok(fs.existsSync(path.join(out, 'playground.html')), 'run npm run build:site first');
  const { examples } = await import(pathToFileURL(path.join(root, 'site', 'src', 'examples.mjs')).href);
  const { chromium } = require('playwright');
  const server = await serve();
  const shots = process.env.BM_PDF_SITE_SCREENSHOTS;
  let browser;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    // PDF previews are blob: frames that headless Chromium aborts; ignore those.
    page.on('requestfailed', request => { if (!request.url().startsWith('blob:')) errors.push(`request failed: ${request.url()}`); });
    page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
    const base = `http://127.0.0.1:${server.address().port}`;

    for (const name of ['index.html', 'docs.html']) {
      await page.goto(`${base}/${name}`);
      await page.waitForLoadState('networkidle');
      if (shots) await page.screenshot({ path: path.join(shots, name.replace('.html', '.png')), fullPage: name === 'index.html' });
      // Every in-page link target exists.
      const missing = await page.evaluate(() => [...document.querySelectorAll('a[href^="#"]')].map(a => a.getAttribute('href').slice(1)).filter(id => id && !document.getElementById(id)));
      assert.deepEqual(missing, [], `${name}: broken in-page links`);
    }
    assert.deepEqual(errors, []);

    await page.goto(`${base}/playground.html#example=create&engine=both`);
    await page.waitForFunction(() => document.querySelectorAll('.result').length === 2, null, { timeout: 60000 });
    for (const example of examples) {
      await page.evaluate(id => { location.hash = `example=${id}&engine=both`; }, example.id);
      await page.evaluate(() => { document.querySelector('#results').textContent = ''; document.querySelector('#run').click(); });
      await page.waitForFunction(() => !document.querySelector('#run').disabled && document.querySelectorAll('.result').length === 2, null, { timeout: 120000 });
      const state = await page.evaluate(() => ({
        status: document.querySelector('#status').textContent,
        failed: document.querySelectorAll('.result.failed').length,
        console: document.querySelector('#console').textContent,
        code: document.querySelector('.cm-content').textContent,
      }));
      assert.equal(state.failed, 0, `${example.id}: ${state.status}\n${state.console}`);
      assert.ok(state.code.includes(example.code.split('\n')[0].trim().slice(0, 30)), `${example.id}: editor shows the example`);
      // Fetch both outputs from the page and check them with pdf-lib.
      const outputs = await page.evaluate(async () => {
        const result = {};
        for (const card of document.querySelectorAll('.result')) {
          card.click();
          const link = document.querySelector('#preview a[download]');
          const bytes = new Uint8Array(await (await fetch(link.href)).arrayBuffer());
          let binary = '';
          for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
          result[card.dataset.engine] = btoa(binary);
        }
        return result;
      });
      const counts = {};
      for (const [engine, base64] of Object.entries(outputs)) {
        const document = await upstream.PDFDocument.load(Buffer.from(base64, 'base64'), { ignoreEncryption: true });
        counts[engine] = document.getPageCount();
      }
      assert.equal(counts['bm-pdf'], counts['pdf-lib'], `${example.id}: page counts differ`);
      if (shots && example.id === 'create-form') await page.screenshot({ path: path.join(shots, 'playground.png') });
    }
    assert.deepEqual(errors, []);

    // Mobile layout renders without horizontal overflow.
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
    for (const name of ['index.html', 'docs.html', 'playground.html']) {
      await phone.goto(`${base}/${name}`);
      await phone.waitForLoadState('networkidle');
      const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 1, `${name} overflows horizontally on a phone by ${overflow}px`);
    }
  } finally {
    await browser?.close();
    server.close();
  }
});
