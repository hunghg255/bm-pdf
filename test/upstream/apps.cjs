'use strict';

// Runs pdf-lib's integration scripts (reference/pdf-lib/apps/node/tests/test*.ts)
// with bm-pdf and with pdf-lib 1.17.1, writes both outputs and compares them:
// page count, page sizes, pdftoppm rasters (mean absolute pixel difference).
//
//   node test/upstream/apps.cjs [testNumber...] [--out dir] [--no-render]
//
// Scripts that add timestamps or random data are compared only on structure,
// since both outputs then legitimately differ.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { execFileSync } = require('node:child_process');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..', '..');
const upstream = path.join(root, 'reference', 'pdf-lib');
const appDir = path.join(upstream, 'apps', 'node');

const args = process.argv.slice(2);
const outAt = args.indexOf('--out');
const outDir = path.resolve(outAt >= 0 ? args[outAt + 1] : path.join(root, 'test-output', 'apps'));
const render = !args.includes('--no-render');
const wanted = args.filter((arg, index) => /^\d+$/.test(arg) && (outAt < 0 || index !== outAt + 1)).map(Number);
fs.mkdirSync(outDir, { recursive: true });

const readAsset = file => fs.readFileSync(path.join(upstream, 'assets', file));
const assets = (() => {
  // Same shape as apps/node/index.ts.
  const font = f => readAsset(`fonts/${f}`);
  const image = f => readAsset(`images/${f}`);
  const pdf = f => readAsset(`pdfs/${f}`);
  return {
    fonts: {
      ttf: {
        ubuntu_r: font('ubuntu/Ubuntu-R.ttf'),
        ubuntu_r_base64: String(font('ubuntu/Ubuntu-R.ttf.base64')),
        bio_rhyme_r: font('bio_rhyme/BioRhymeExpanded-Regular.ttf'),
        press_start_2p_r: font('press_start_2p/PressStart2P-Regular.ttf'),
        indie_flower_r: font('indie_flower/IndieFlower.ttf'),
        great_vibes_r: font('great_vibes/GreatVibes-Regular.ttf'),
        nunito: font('nunito/Nunito-Regular.ttf'),
      },
      otf: {
        fantasque_sans_mono_bi: font('fantasque/OTF/FantasqueSansMono-BoldItalic.otf'),
        apple_storm_r: font('apple_storm/AppleStormCBo.otf'),
        hussar_3d_r: font('hussar_3d/Hussar3DFour.otf'),
        source_hans_jp: font('source_hans_jp/SourceHanSerifJP-Regular.otf'),
      },
    },
    images: {
      jpg: {
        cat_riding_unicorn: image('cat_riding_unicorn.jpg'),
        cat_riding_unicorn_base64: String(image('cat_riding_unicorn.jpg.base64')),
        minions_laughing: image('minions_laughing.jpg'),
        cmyk_colorspace: image('cmyk_colorspace.jpg'),
      },
      png: {
        greyscale_bird: image('greyscale_bird.png'),
        greyscale_bird_base64_uri: String(image('greyscale_bird.png.base64.uri')),
        minions_banana_alpha: image('minions_banana_alpha.png'),
        minions_banana_no_alpha: image('minions_banana_no_alpha.png'),
        small_mario: image('small_mario.png'),
        etwe: image('etwe.png'),
        self_drive: image('self_drive.png'),
        mario_emblem: image('mario_emblem.png'),
      },
    },
    pdfs: {
      normal: pdf('normal.pdf'),
      normal_base64: String(pdf('normal.pdf.base64')),
      with_update_sections: pdf('with_update_sections.pdf'),
      with_update_sections_base64_uri: String(pdf('with_update_sections.pdf.base64.uri')),
      linearized_with_object_streams: pdf('linearized_with_object_streams.pdf'),
      with_large_page_count: pdf('with_large_page_count.pdf'),
      with_missing_endstream_eol_and_polluted_ctm: pdf('with_missing_endstream_eol_and_polluted_ctm.pdf'),
      with_newline_whitespace_in_indirect_object_numbers: pdf('with_newline_whitespace_in_indirect_object_numbers.pdf'),
      with_comments: pdf('with_comments.pdf'),
      with_cropbox: pdf('with_cropbox.pdf'),
      us_constitution: pdf('us_constitution.pdf'),
      simple_pdf_2_example: pdf('pdf20examples/Simple PDF 2.0 file.pdf'),
      with_combed_fields: pdf('with_combed_fields.pdf'),
      dod_character: pdf('dod_character.pdf'),
      with_xfa_fields: pdf('with_xfa_fields.pdf'),
      fancy_fields: pdf('fancy_fields.pdf'),
      form_to_flatten: pdf('form_to_flatten.pdf'),
      with_annots: pdf('with_annots.pdf'),
    },
  };
})();

function loadTest(file, library) {
  const source = fs.readFileSync(file, 'utf8');
  const { code } = esbuild.transformSync(source, { loader: 'ts', format: 'cjs', target: 'node18', sourcefile: file });
  const module = new Module(file, null);
  module.filename = file;
  const parentRequire = Module.createRequire(path.join(root, 'package.json'));
  const testRequire = request => {
    if (request === '../../..' || request === '..') return request === '..' ? {} : library;
    if (request === 'fs') return fs;
    return parentRequire(request);
  };
  const run = require('node:vm').runInThisContext(Module.wrap(code), { filename: file });
  run.call(module.exports, module.exports, testRequire, module, file, path.dirname(file));
  return module.exports.default;
}

// Scripts touching the clock or randomness differ from run to run by design.
const nondeterministic = new Set([14]);

function rasterize(file, prefix) {
  execFileSync('pdftoppm', ['-r', '30', '-gray', file, prefix], { stdio: ['ignore', 'ignore', 'pipe'] });
  return fs.readdirSync(path.dirname(prefix)).filter(name => name.startsWith(path.basename(prefix) + '-')).sort()
    .map(name => fs.readFileSync(path.join(path.dirname(prefix), name)));
}

function pgmPixels(buffer) {
  // P5 header: magic, width, height, maxval, each separated by whitespace.
  let offset = 0; const fields = [];
  while (fields.length < 4) {
    while (/\s/.test(String.fromCharCode(buffer[offset]))) offset++;
    let start = offset;
    while (!/\s/.test(String.fromCharCode(buffer[offset]))) offset++;
    fields.push(buffer.toString('latin1', start, offset));
  }
  return { width: +fields[1], height: +fields[2], data: buffer.subarray(offset + 1) };
}

function diff(a, b) {
  const x = pgmPixels(a); const y = pgmPixels(b);
  if (x.width !== y.width || x.height !== y.height) return Infinity;
  let sum = 0;
  for (let i = 0; i < x.data.length; i++) sum += Math.abs(x.data[i] - y.data[i]);
  return sum / x.data.length;
}

function pypdfCheck(file) {
  const script = 'import sys,pypdf\nr=pypdf.PdfReader(sys.argv[1],strict=True)\nprint(len(r.pages))\nfor p in r.pages: p.extract_text()';
  return execFileSync('python3', ['-I', '-c', script, file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function main() {
  process.chdir(upstream); // some scripts read assets by relative path
  const bm = require(root);
  const lib = require('pdf-lib');
  const numbers = wanted.length ? wanted : Array.from({ length: 18 }, (_, index) => index + 1);
  let failures = 0;
  const originalLog = console.log;
  for (const number of numbers) {
    const file = path.join(appDir, 'tests', `test${number}.ts`);
    const lines = [];
    try {
      console.log = () => {};
      let expected; let actual;
      try {
        expected = await loadTest(file, lib)(assets);
        actual = await loadTest(file, bm)(assets);
      } finally { console.log = originalLog; }
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), `apps-${number}-`));
      const ours = path.join(outDir, `test${number}.bm-pdf.pdf`);
      const theirs = path.join(outDir, `test${number}.pdf-lib.pdf`);
      fs.writeFileSync(ours, actual); fs.writeFileSync(theirs, expected);
      const reloaded = await lib.PDFDocument.load(actual, { ignoreEncryption: true });
      const reference = await lib.PDFDocument.load(expected, { ignoreEncryption: true });
      const sizes = doc => doc.getPages().map(page => page.getSize()).map(({ width, height }) => `${Math.round(width)}x${Math.round(height)}`).join(',');
      if (reloaded.getPageCount() !== reference.getPageCount()) throw new Error(`page count ${reloaded.getPageCount()} != ${reference.getPageCount()}`);
      if (sizes(reloaded) !== sizes(reference)) throw new Error(`page sizes ${sizes(reloaded)} != ${sizes(reference)}`);
      lines.push(`${reloaded.getPageCount()} pages`);
      let pypdf;
      try { pypdf = pypdfCheck(ours); lines.push('pypdf strict ok'); } catch (error) { pypdf = String(error.stderr || error.message).trim().split('\n').pop(); lines.push(`pypdf: ${pypdf}`); }
      if (render) {
        const a = rasterize(ours, path.join(dir, 'ours'));
        const b = rasterize(theirs, path.join(dir, 'theirs'));
        if (a.length !== b.length) throw new Error(`rendered ${a.length} pages, pdf-lib ${b.length}`);
        const diffs = a.map((page, index) => diff(page, b[index]));
        const worst = Math.max(...diffs);
        const bad = diffs.map((value, index) => [value, index + 1]).filter(([value]) => value > 2);
        lines.push(`max raster diff ${worst.toFixed(2)}`);
        if (bad.length && !nondeterministic.has(number)) throw new Error(`pages differ from pdf-lib: ${bad.map(([value, page]) => `p${page}=${value.toFixed(1)}`).join(' ')}`);
      }
      fs.rmSync(dir, { recursive: true, force: true });
      originalLog(`ok   test${number}  ${lines.join(', ')}`);
    } catch (error) {
      console.log = originalLog;
      failures++;
      originalLog(`FAIL test${number}  ${error && error.stack ? error.stack.split('\n').slice(0, 4).join('\n       ') : error}`);
    }
  }
  originalLog(`\napps: ${numbers.length - failures} passed, ${failures} failed`);
  process.exitCode = failures ? 1 : 0;
}

main();
