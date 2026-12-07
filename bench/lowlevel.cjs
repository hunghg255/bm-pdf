'use strict';
// Low-level API: bm-pdf's own lowlevel/ code against pdf-lib's same classes.
// Usage: node bench/lowlevel.cjs [runs]: one process per engine, a table.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const engine = process.argv[2];
if (!['pdf-lib', 'native', 'wasm'].includes(engine)) {
  const runs = process.argv[2] || '10';
  const engines = ['pdf-lib', 'native', 'wasm'];
  const data = Object.fromEntries(engines.map(name => [name, JSON.parse(execFileSync(process.execPath, [__filename, name, runs], { encoding: 'utf8', env: { ...process.env, BM_PDF_WASM: name === 'wasm' ? '1' : '0' } }).trim().split('\n').pop())]));
  const cell = value => (typeof value === 'number' ? `${value >= 100 ? value.toFixed(0) : value >= 0.1 ? value.toFixed(1) : value.toFixed(2)} ms` : value.startsWith('error') && /not a function|is not a constructor|undefined/.test(value) ? 'not exported' : value);
  console.log('| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm |\n|---|---|---|---|');
  for (const name of Object.keys(data['pdf-lib']).filter(key => key !== 'rss')) console.log(`| ${name} | ${engines.map(e => cell(data[e][name])).join(' | ')} |`);
  console.log(`| peak RSS | ${engines.map(e => `${data[e].rss.toFixed(0)} MB`).join(' | ')} |`);
  return;
}
const lib = engine === 'pdf-lib' ? require('pdf-lib') : require(root);
const assets = process.env.BENCH_ASSETS || path.join(root, 'reference', 'pdf-lib', 'assets');
const pdf = fs.readFileSync(path.join(assets, 'pdfs/with_large_page_count.pdf'));
const normal = fs.readFileSync(path.join(assets, 'pdfs/normal.pdf'));
const png = fs.readFileSync(path.join(assets, 'images/minions_banana_alpha.png'));
const jpg = fs.readFileSync(path.join(assets, 'images/cat_riding_unicorn.jpg'));
const content = Buffer.from('BT /F1 12 Tf 72 712 Td (Hello world) Tj ET 0 0 1 rg 10 10 100 100 re f\n'.repeat(20000));
const svg = 'M 0,20 L 100,160 Q 130,200 150,120 C 190,-40 200,200 300,150 A 50 50 0 0 1 350 200 Z '.repeat(200);
const scenarios = {
  'PDFParser: parse normal.pdf (78 KB)': () => lib.PDFParser.forBytesWithOptions(normal).parseDocument(),
  'PDFParser: parse with_large_page_count (8.5 MB)': () => lib.PDFParser.forBytesWithOptions(pdf).parseDocument(),
  'context.flateStream: deflate 1.4 MB content': () => { const c = lib.PDFContext.create(); return c.flateStream(content).getContents().length; },
  'PngEmbedder.for + embed': async () => { const c = lib.PDFContext.create(); const e = await lib.PngEmbedder.for(png); return e.embedIntoContext(c); },
  'JpegEmbedder.for + embed': async () => { const c = lib.PDFContext.create(); const e = await lib.JpegEmbedder.for(jpg); return e.embedIntoContext(c); },
  'svgPathToOperators (1000 commands)': () => lib.svgPathToOperators(svg).length,
  'PDFObjectCopier: load + copy 100 pages': async () => { const src = await lib.PDFDocument.load(pdf); const dst = await lib.PDFDocument.create(); const copier = lib.PDFObjectCopier.for(src.context, dst.context); for (let i = 0; i < 100; i++) copier.copy(src.getPage(i).node); },
};
(async () => {
  const runs = Number(process.argv[3] || 10);
  const out = {};
  for (const [name, fn] of Object.entries(scenarios)) {
    try {
      await fn();
      const times = [];
      for (let i = 0; i < runs; i++) { const s = process.hrtime.bigint(); await fn(); times.push(Number(process.hrtime.bigint() - s) / 1e6); }
      times.sort((a, b) => a - b);
      out[name] = times[times.length >> 1];
    } catch (e) { out[name] = 'error: ' + e.message.slice(0, 60); }
  }
  out.rss = process.resourceUsage().maxRSS / 1024;
  console.log(JSON.stringify(out));
})();
