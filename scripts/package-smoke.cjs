'use strict';
// Installs a packed bm-pdf tarball into an empty project and checks that it
// works there as a consumer would use it: the native addon for this platform
// (from prebuilds/), the WebAssembly build, and the same output from both.
// Usage: node scripts/package-smoke.cjs bm-pdf-<version>.tgz
//   BM_PDF_SMOKE_NATIVE=0 skips the native check (platforms without a prebuild).
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tarball = path.resolve(process.argv[2] || '');
if (!process.argv[2] || !fs.existsSync(tarball)) throw new Error('Usage: node scripts/package-smoke.cjs <tarball>');

const project = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-pdf-smoke-'));
fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'bm-pdf-smoke', version: '1.0.0', private: true }));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
execFileSync(npm, ['install', '--no-audit', '--no-fund', tarball], { cwd: project, stdio: 'inherit', shell: process.platform === 'win32' });

// The package ships its TypeScript declarations.
for (const file of ['types/index.d.ts', 'types/browser.d.mts', 'types/pdf-lib/index.d.ts']) {
  if (!fs.existsSync(path.join(project, 'node_modules', 'bm-pdf', file))) throw new Error(`The package is missing ${file}`);
}
// The browser build's chunks: every relative import in dist/ must resolve.
const distDirectory = path.join(project, 'node_modules', 'bm-pdf', 'dist');
for (const file of ['bm-pdf.browser.mjs', 'bm-pdf.browser.min.mjs', ...fs.readdirSync(path.join(distDirectory, 'chunks')).filter(name => name.endsWith('.mjs')).map(name => `chunks/${name}`)]) {
  const text = fs.readFileSync(path.join(distDirectory, file), 'utf8');
  for (const [, specifier] of text.matchAll(/(?:from|import\()\s*["'](\.{1,2}\/[^"']+)["']/g)) {
    if (!fs.existsSync(path.join(path.dirname(path.join(distDirectory, file)), specifier))) throw new Error(`dist/${file} imports ${specifier}, which the package is missing`);
  }
}

const script = `
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
(async () => {
  const { PDFDocument, StandardFonts, rgb } = require('bm-pdf');
  const document = await PDFDocument.create({ updateMetadata: false });
  const font = await document.embedFont(StandardFonts.Helvetica);
  const page = document.addPage([300, 200]);
  page.drawText('bm-pdf smoke test', { x: 20, y: 150, size: 14, font });
  page.drawEllipse({ x: 150, y: 80, xScale: 40, yScale: 20, color: rgb(0.2, 0.4, 0.8) });
  const form = document.getForm();
  form.createTextField('name').addToPage(page, { x: 20, y: 20, width: 120, height: 24 });
  form.getTextField('name').setText('Ada');
  const bytes = await document.save();
  assert.equal(Buffer.from(bytes.subarray(0, 5)).toString('latin1'), '%PDF-');
  const reloaded = await PDFDocument.load(bytes, { updateMetadata: false });
  assert.equal(reloaded.getPageCount(), 1);
  assert.equal(reloaded.getForm().getTextField('name').getText(), 'Ada');
  console.log(crypto.createHash('sha256').update(await reloaded.save()).digest('hex'));
})().catch(error => { console.error(error); process.exit(1); });
`;

function run(mode) {
  const env = { ...process.env, BM_PDF_WASM: mode === 'wasm' ? '1' : '0' };
  const output = execFileSync(process.execPath, ['-e', script], { cwd: project, env, encoding: 'utf8' }).trim();
  console.log(`${mode}: ${output}`);
  return output;
}

const wasm = run('wasm');
if (process.env.BM_PDF_SMOKE_NATIVE !== '0') {
  const native = run('native');
  if (native !== wasm) throw new Error('Native and WebAssembly builds saved different bytes');
}
fs.rmSync(project, { recursive: true, force: true });
console.log('package smoke test passed');
