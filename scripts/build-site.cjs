'use strict';
// Builds the documentation site and playground into site-out/ (GitHub Pages).
//   npm run build:wasm && npm run build:browser && npm run build:site
// Pages: site/*.html templates. Shared header/footer, highlighted code and the
// examples (site/src/examples.mjs, also used by the playground) are filled in
// here; the benchmark tables come from bench/RESULTS.md. The playground bundle
// (CodeMirror) is built with esbuild. Sample PDFs are generated with bm-pdf.
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const { parser } = require('@lezer/javascript');
const { highlightCode, classHighlighter } = require('@lezer/highlight');

const root = path.join(__dirname, '..');
const site = path.join(root, 'site');
const out = path.join(root, 'site-out');
const dist = path.join(root, 'dist');
const pkg = require(path.join(root, 'package.json'));

for (const file of ['bm-pdf.browser.min.mjs', 'bm-pdf.wasm']) {
  if (!fs.existsSync(path.join(dist, file))) throw new Error(`dist/${file} is missing: run npm run build:wasm && npm run build:browser first`);
}

fs.rmSync(out, { recursive: true, force: true });
for (const directory of ['assets', 'lib', 'vendor', 'samples']) fs.mkdirSync(path.join(out, directory), { recursive: true });

// ------------------------------------------------------------------ helpers

const escapeHtml = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function highlight(code) {
  let html = '';
  highlightCode(code, parser.parse(code), classHighlighter,
    (text, classes) => { html += classes ? `<span class="${classes}">${escapeHtml(text)}</span>` : escapeHtml(text); },
    () => { html += '\n'; });
  return `<pre><code>${html}</code></pre>`;
}

const repository = 'https://github.com/hunghg255/bm-pdf';
const nav = [['index.html', 'Home'], ['docs.html', 'Docs'], ['playground.html', 'Playground'], [repository, 'GitHub'], ['https://www.npmjs.com/package/bm-pdf', 'npm']];
const header = page => `<header class="site-header"><div class="inner">
  <a class="brand" href="index.html"><span class="mark" aria-hidden="true"></span>bm-pdf</a>
  <nav class="site-nav" aria-label="Site">${nav.map(([href, label]) => `<a href="${href}"${href === page ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
</div></header>`;
const footer = `<footer class="site-footer"><div class="inner">
  <span>bm-pdf ${escapeHtml(pkg.version)} · API compatible with <a href="https://github.com/Hopding/pdf-lib">pdf-lib</a> 1.17.1</span>
  <span><a href="${repository}">Source</a> · <a href="${repository}/issues">Issues</a> · <a href="${repository}/blob/main/THIRD_PARTY_NOTICES.md">Notices</a></span>
</div></footer>`;

// ------------------------------------------------------------------ benchmark tables

function benchmarkRows(heading) {
  const text = fs.readFileSync(path.join(root, 'bench', 'RESULTS.md'), 'utf8');
  const start = text.indexOf(heading);
  if (start < 0) throw new Error(`bench/RESULTS.md has no "${heading}"`);
  const lines = text.slice(start).split('\n');
  const first = lines.findIndex(line => line.startsWith('| Scenario'));
  const rows = [];
  for (const line of lines.slice(first + 2)) {
    if (!line.startsWith('|')) break;
    const cells = line.split('|').slice(1, -1).map(cell => cell.trim());
    const speedup = Number.parseFloat(cells.find(cell => /^\d+(\.\d+)?x$/.test(cell)));
    if (!Number.isFinite(speedup)) continue; // module load / RSS rows
    rows.push({ scenario: cells[0], before: cells[1], after: cells[2], speedup });
  }
  if (!rows.length) throw new Error(`No benchmark rows under "${heading}"`);
  const maximum = Math.max(...rows.map(row => row.speedup));
  return rows.map(row => `          <tr title="${escapeHtml(`${row.scenario}: pdf-lib ${row.before}, bm-pdf ${row.after}`)}"><td class="scenario">${escapeHtml(row.scenario)}</td><td class="num hide-narrow">${escapeHtml(row.before)}</td><td class="num hide-narrow">${escapeHtml(row.after)}</td><td class="barcell"><div class="bar"><span style="width:${(row.speedup / maximum * 68).toFixed(1)}%"></span><b style="left:${(row.speedup / maximum * 68).toFixed(1)}%">${row.speedup}×</b></div></td></tr>`).join('\n');
}

// ------------------------------------------------------------------ documentation content

const snippets = {
  hello: `import { PDFDocument, StandardFonts, rgb } from 'bm-pdf';

const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
const page = doc.addPage([595, 842]);
page.drawText('Hello from Zig!', {
  x: 50, y: 760, size: 32, font,
  color: rgb(0.78, 0.22, 0.12),
});
const bytes = await doc.save();`,
  node: `const { PDFDocument, StandardFonts, rgb } = require('bm-pdf');
const fs = require('node:fs/promises');

async function main() {
  const doc = await PDFDocument.load(await fs.readFile('input.pdf'));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const [page] = doc.getPages();
  page.drawText('Approved', { x: 50, y: 50, size: 24, font, color: rgb(0, 0.5, 0) });
  await fs.writeFile('output.pdf', await doc.save());
}

main();`,
  browser: `import init, { PDFDocument, StandardFonts } from 'bm-pdf';

await init(); // once, before the first use

const doc = await PDFDocument.create();
const page = doc.addPage();
page.drawText('Made in the browser', { x: 50, y: 700, font: await doc.embedFont(StandardFonts.Helvetica) });
const bytes = await doc.save();
const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));`,
  bundler: `import init from 'bm-pdf';
// Vite: import wasmUrl from 'bm-pdf/bm-pdf.wasm?url';
const wasmUrl = new URL('bm-pdf/bm-pdf.wasm', import.meta.url);
await init(wasmUrl);`,
  cdn: `<script type="module">
  import init, { PDFDocument } from 'https://cdn.jsdelivr.net/npm/bm-pdf@${pkg.version}/dist/bm-pdf.browser.min.mjs';
  await init(); // fetches bm-pdf.wasm from the same folder
  const doc = await PDFDocument.create();
</script>`,
};

const differences = [
  'In browsers the engine loads asynchronously: <code>await init()</code> before the first call. In Node.js nothing changes.',
  'In browsers, pdf-lib\'s low-level classes (<code>PDFParser</code>, embedders, <code>PDFPageLeaf</code>, <code>PDFAcro*</code>, …) need <code>await loadLowLevel()</code> first; see <a href="#low-level">Browsers and bundlers</a>.',
  'In browsers, page content you draw is Flate-compressed as in pdf-lib, and files are about as small as pdf-lib\'s or smaller. In Node.js it is saved uncompressed by default, which is faster but makes files with a lot of drawn text often 5–8 times larger. <code>save({ compress: true })</code> or <code>{ compress: false }</code> chooses explicitly. Loaded content keeps its compression; images, fonts and embedded pages are always compressed.',
  'Errors from the engine have a readable message and the engine\'s error name in <code>error.code</code> (for example <code>InvalidPdfHeader</code>). Where pdf-lib throws one of its error classes, bm-pdf throws the same class with the same message.',
  'pdf-lib prints <code>console.warn</code> messages while parsing damaged files; bm-pdf repairs them without printing.',
  'For loaded documents, <code>context.trailerInfo</code> is read-only (the engine writes the trailer), and objects the engine creates when it saves, such as a rebuilt page tree, have temporary object numbers above 2<sup>30</sup> until then. <code>largestObjectNumber</code> also counts the file\'s cross-reference streams, so it can be a little larger than pdf-lib\'s.',
  'The metadata and file ID of linearized files are read from the document trailer; pdf-lib reads the first-page trailer and finds neither.',
  'Errors are real subclasses (<code>instanceof EncryptedPDFError</code> works); pdf-lib 1.17.1\'s compiled classes return plain <code>Error</code> objects.',
];

const limits = `<p>All 620 tests of pdf-lib's own test suite pass against bm-pdf, along with bm-pdf's own 330+ tests on both engines, a browser test, and a package test on every platform above. The table below lists what is still being worked on; <a href="${repository}/issues">tell us</a> what you need.</p>
    <table>
      <thead><tr><th>Area</th><th>Status</th></tr></thead>
      <tbody>
        <tr><td>Custom fonts</td><td>Works with <code>@pdf-lib/fontkit</code> (TrueType and OpenType/CFF, subsetting, Unicode text). Complex scripts are shaped by fontkit as in pdf-lib.</td></tr>
        <tr><td>Low-level object API (<code>PDFContext</code>, <code>PDFDict</code>, …)</td><td>Available and used by pdf-lib's tests (<code>context.obj</code>, <code>register</code>, <code>lookup</code>, <code>trailerInfo</code>, …). Objects the engine manages (the page tree, pages, fonts, images) are edited through the high-level API; <code>context.assign</code> and <code>delete</code> on them throw instead of being silently ignored.</td></tr>
        <tr><td>Encrypted PDFs</td><td>As in pdf-lib: loading needs <code>ignoreEncryption: true</code>, and encrypted content is not decrypted.</td></tr>
      </tbody>
    </table>`;

function exampleSections(examples) {
  return examples.map(example => `    <section class="example" id="example-${example.id}">
      <div class="meta"><h3>${escapeHtml(example.title)}</h3><a href="playground.html#example=${example.id}">Open in playground ▸</a></div>
      <p>${escapeHtml(example.summary)}</p>
${highlight(example.code.trimEnd())}
    </section>`).join('\n');
}

// ------------------------------------------------------------------ build

async function main() {
  const { examples } = await import(require('node:url').pathToFileURL(path.join(site, 'src', 'examples.mjs')).href);
  const shared = page => ({ HEADER: header(page), FOOTER: footer, VERSION: escapeHtml(pkg.version) });
  const fill = (template, values) => template.replace(/\{\{([A-Z_]+)(?::([a-z]+))?\}\}/g, (match, key, argument) => {
    if (key === 'CODE') {
      if (!snippets[argument]) throw new Error(`Unknown snippet ${argument}`);
      return highlight(snippets[argument]);
    }
    if (!(key in values)) throw new Error(`Unfilled placeholder ${match}`);
    return values[key];
  });
  const pages = {
    'index.html': { HELLO_CODE: highlight(snippets.hello), NODE_ROWS: benchmarkRows('Run 1:'), BROWSER_ROWS: benchmarkRows('## Browser') },
    'docs.html': {
      EXAMPLE_TOC: examples.map(example => `      <li><a href="#example-${example.id}">${escapeHtml(example.title)}</a></li>`).join('\n'),
      EXAMPLES: exampleSections(examples),
      DIFFERENCES: differences.map(item => `      <li>${item}</li>`).join('\n'),
      LIMITS: limits,
    },
    'playground.html': {},
  };
  for (const [page, values] of Object.entries(pages)) {
    const template = fs.readFileSync(path.join(site, page), 'utf8');
    fs.writeFileSync(path.join(out, page), fill(template, { ...shared(page), ...values }));
  }

  for (const file of fs.readdirSync(path.join(site, 'assets'))) fs.copyFileSync(path.join(site, 'assets', file), path.join(out, 'assets', file));
  await esbuild.build({
    entryPoints: [path.join(site, 'src', 'playground.js')],
    bundle: true, format: 'esm', minify: true, target: 'es2020', legalComments: 'linked',
    outfile: path.join(out, 'assets', 'playground.js'),
    logLevel: 'warning',
  });

  fs.copyFileSync(path.join(dist, 'bm-pdf.browser.min.mjs'), path.join(out, 'lib', 'bm-pdf.mjs'));
  fs.copyFileSync(path.join(dist, 'bm-pdf.wasm'), path.join(out, 'lib', 'bm-pdf.wasm'));
  // The module imports its chunks (shared code, and the low-level API that
  // loadLowLevel() fetches) from ./chunks/.
  fs.mkdirSync(path.join(out, 'lib', 'chunks'));
  for (const chunk of fs.readdirSync(path.join(dist, 'chunks')).filter(file => file.includes('.min-') && !file.endsWith('.map'))) {
    fs.copyFileSync(path.join(dist, 'chunks', chunk), path.join(out, 'lib', 'chunks', chunk));
  }
  for (const legal of fs.readdirSync(dist).filter(file => file.startsWith('bm-pdf.browser.min.mjs') && file.endsWith('.LEGAL.txt'))) {
    fs.copyFileSync(path.join(dist, legal), path.join(out, 'lib', 'bm-pdf.mjs.LEGAL.txt'));
  }
  const vendor = [
    [require.resolve('pdf-lib/dist/pdf-lib.min.js'), 'pdf-lib.min.js'],
    [path.join(path.dirname(require.resolve('pdf-lib/package.json')), 'LICENSE.md'), 'pdf-lib.LICENSE.md'],
    [path.join(path.dirname(require.resolve('@pdf-lib/fontkit/package.json')), 'dist', 'fontkit.umd.min.js'), 'fontkit.umd.min.js'],
  ];
  for (const [from, to] of vendor) {
    if (!fs.existsSync(from)) throw new Error(`Missing vendor file ${from}`);
    fs.copyFileSync(from, path.join(out, 'vendor', to));
  }
  // @pdf-lib/fontkit ships no license file; its package.json declares MIT.
  const fontkitPackage = require('@pdf-lib/fontkit/package.json');
  fs.writeFileSync(path.join(out, 'vendor', 'fontkit.LICENSE.txt'), `@pdf-lib/fontkit ${fontkitPackage.version}, a fork of fontkit by Devon Govett.\nLicense: ${fontkitPackage.license} (declared in its package.json).\nSource: https://github.com/Hopding/fontkit\n`);

  for (const file of fs.readdirSync(path.join(site, 'samples'))) fs.copyFileSync(path.join(site, 'samples', file), path.join(out, 'samples', file));
  fs.copyFileSync(path.join(root, 'test', 'fixtures', 'fonts', 'Ubuntu-R.ttf'), path.join(out, 'samples', 'Ubuntu-R.ttf'));
  fs.copyFileSync(path.join(root, 'test', 'fixtures', 'ubuntu-font-license.txt'), path.join(out, 'samples', 'Ubuntu-R.LICENSE.txt'));
  const { samplePdf, formPdf } = require('./site-samples.cjs');
  fs.writeFileSync(path.join(out, 'samples', 'sample.pdf'), await samplePdf());
  fs.writeFileSync(path.join(out, 'samples', 'form.pdf'), await formPdf());

  fs.writeFileSync(path.join(out, '.nojekyll'), '');
  console.log(`site-out/: ${fs.readdirSync(out).join(', ')}`);
}

main().catch(error => { console.error(error); process.exit(1); });
