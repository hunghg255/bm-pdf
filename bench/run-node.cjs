'use strict';
// Usage: node bench/run-node.cjs [pdf-lib|native|wasm] [runs]
// Prints one JSON object: median/min ms and output size per scenario.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const engine = process.argv[2] || 'native';
const runs = Number(process.argv[3] || 5);
if (engine === 'wasm') process.env.BM_PDF_WASM = '1';
if (engine === 'native') process.env.BM_PDF_WASM = '0';
const { scenarios, assetFiles } = require('./scenarios.js');
const assetRoot = process.env.BENCH_ASSETS || path.join(root, 'reference', 'pdf-lib', 'assets');
const assets = Object.fromEntries(Object.entries(assetFiles).map(([key, file]) => [key, new Uint8Array(readFileSync(path.join(assetRoot, file)))]));
assets.ttf = new Uint8Array(readFileSync(path.join(root, 'test', 'fixtures', 'fonts', 'Ubuntu-R.ttf')));
const fontkit = require('@pdf-lib/fontkit');

(async () => {
  const startup = process.hrtime.bigint();
  const L = engine === 'pdf-lib' ? require('pdf-lib') : require(root);
  const loadMs = Number(process.hrtime.bigint() - startup) / 1e6;
  const quiet = console.warn; const log = console.log;
  const results = {};
  for (const [name, run] of Object.entries(scenarios)) {
    const times = [];
    let size = 0;
    console.warn = console.log = () => {};
    try {
      size = (await run(L, assets, fontkit)).length; // warm-up
      for (let i = 0; i < runs; i++) {
        const started = process.hrtime.bigint();
        await run(L, assets, fontkit);
        times.push(Number(process.hrtime.bigint() - started) / 1e6);
      }
    } catch (error) { results[name] = { error: error.message }; continue; } finally { console.warn = quiet; console.log = log; }
    times.sort((a, b) => a - b);
    results[name] = { median: times[times.length >> 1], min: times[0], size };
  }
  console.log(JSON.stringify({ engine, loadMs, maxRssMB: process.resourceUsage().maxRSS / 1024, results }));
})();
