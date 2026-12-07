'use strict';
// Usage: node bench/run-browser.cjs [runs]
// Runs bench/scenarios.js in headless Chromium with pdf-lib's browser build and
// the bm-pdf WebAssembly bundle (npm run build:wasm && npm run build:browser).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.join(__dirname, '..');
const runs = Number(process.argv[2] || 5);
const assetRoot = process.env.BENCH_ASSETS || path.join(root, 'reference', 'pdf-lib', 'assets');
const routes = {
  '/dist/': path.join(root, 'dist'),
  '/bench/': __dirname,
  '/pdf-lib/': path.join(root, 'node_modules', 'pdf-lib', 'dist'),
  '/fontkit/': path.join(root, 'node_modules', '@pdf-lib', 'fontkit', 'dist'),
  '/assets/': assetRoot,
  '/fonts/': path.join(root, 'test', 'fixtures', 'fonts'),
};
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/') { response.writeHead(200, { 'content-type': 'text/html' }); return response.end('<!doctype html><meta charset="utf-8">'); }
  const prefix = Object.keys(routes).find(key => url.pathname.startsWith(key));
  const file = prefix && path.join(routes[prefix], decodeURIComponent(url.pathname.slice(prefix.length)));
  if (!file || !fs.existsSync(file)) { response.writeHead(404); return response.end(); }
  response.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(response);
});

async function measure(browser, origin, engine) {
  const page = await browser.newPage();
  await page.goto(origin);
  return page.evaluate(async ({ engine, runs }) => {
    const load = src => new Promise((resolve, reject) => { const s = document.createElement('script'); s.src = src; s.onload = resolve; s.onerror = reject; document.head.append(s); });
    await load('/fontkit/fontkit.umd.min.js');
    await load('/bench/scenarios.js');
    const { scenarios, assetFiles } = window.benchScenarios;
    const assets = {};
    for (const [key, file] of Object.entries(assetFiles)) assets[key] = new Uint8Array(await (await fetch(`/assets/${file}`)).arrayBuffer());
    assets.ttf = new Uint8Array(await (await fetch('/fonts/Ubuntu-R.ttf')).arrayBuffer());
    const started = performance.now();
    let L;
    if (engine === 'pdf-lib') { await load('/pdf-lib/pdf-lib.min.js'); L = window.PDFLib; }
    else { const module = await import('/dist/bm-pdf.browser.min.mjs'); L = await module.default(); }
    const loadMs = performance.now() - started;
    const results = {};
    const { warn, log } = console;
    console.warn = console.log = () => {};
    for (const [name, run] of Object.entries(scenarios)) {
      try {
        const size = (await run(L, assets, window.fontkit)).length;
        const times = [];
        for (let i = 0; i < runs; i++) { const t = performance.now(); await run(L, assets, window.fontkit); times.push(performance.now() - t); }
        times.sort((a, b) => a - b);
        results[name] = { median: times[times.length >> 1], size };
      } catch (error) { results[name] = { error: String(error && error.message) }; }
    }
    console.warn = warn; console.log = log;
    return { loadMs, results };
  }, { engine, runs });
}

server.listen(0, async () => {
  const origin = `http://localhost:${server.address().port}/`;
  const browser = await chromium.launch();
  try {
    const base = await measure(browser, origin, 'pdf-lib');
    const ours = await measure(browser, origin, 'bm-pdf');
    const ms = v => (v >= 100 ? v.toFixed(0) : v.toFixed(1));
    const lines = [`Chromium ${browser.version()}`, '| Scenario | pdf-lib | bm-pdf (wasm) | speedup |', '|---|---|---|---|'];
    for (const name of Object.keys(base.results)) {
      const a = base.results[name]; const b = ours.results[name];
      lines.push(`| ${name} | ${a.error ? 'error' : `${ms(a.median)} ms`} | ${b.error ? `error: ${b.error}` : `${ms(b.median)} ms`} | ${a.error || b.error ? '-' : `${(a.median / b.median).toFixed(1)}x`} |`);
    }
    lines.push(`| library load (incl. wasm compile) | ${ms(base.loadMs)} ms | ${ms(ours.loadMs)} ms | |`);
    console.log(lines.join('\n'));
  } finally { await browser.close(); server.close(); }
});
