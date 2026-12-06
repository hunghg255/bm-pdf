'use strict';
// Generates compat.js: pdf-lib's low-level modules that bm-pdf does not
// implement itself (parsers, decode streams, embedders, page tree nodes,
// utilities...), compiled from reference/pdf-lib/src. Every upstream module
// whose names bm-pdf already exports is replaced by bm-pdf's own objects, so
// the compiled code shares one object model with the rest of the library.
//
//   node scripts/build-compat.cjs

const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const source = path.join(root, 'reference', 'pdf-lib', 'src');
const base = require(path.join(root, 'index.js'));
const previous = fs.existsSync(path.join(root, 'compat-names.js')) ? new Set(require(path.join(root, 'compat-names.js'))) : new Set();
const provided = new Set(Object.keys(base).filter(name => !previous.has(name)));

function files(directory) {
  const result = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...files(full));
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) result.push(full);
  }
  return result;
}

// Exported names per module.
const exportsOf = new Map();
for (const file of files(source)) {
  const result = esbuild.buildSync({ entryPoints: [file], bundle: false, format: 'esm', write: false, metafile: true, outdir: '/tmp/out', logLevel: 'silent' });
  const output = Object.values(result.metafile.outputs)[0];
  exportsOf.set(file, output.exports);
}

const isIndex = file => path.basename(file) === 'index.ts';
const defaultName = file => path.basename(file, '.ts');

// How a module is served: original source, bm-pdf's objects, or both.
// bm-pdf's own ViewerPreferences is backed by the native catalog; upstream
// code needs the dictionary-based one.
const ownSource = new Set(['ViewerPreferences.ts']);
function plan(file) {
  if (isIndex(file) || ownSource.has(path.basename(file))) return { mode: 'source' };
  const names = exportsOf.get(file);
  const mine = names.filter(name => name === 'default' ? provided.has(defaultName(file)) : provided.has(name));
  if (!mine.length) return { mode: 'source' };
  return { mode: mine.length === names.length ? 'base' : 'mixed', mine };
}

function shim(file, mine, mixed) {
  const lines = [`const base = require('bm-pdf-base');`];
  const named = mine.filter(name => name !== 'default');
  if (mixed) lines.push(`export * from ${JSON.stringify(file + '?original')};`);
  if (mixed && !mine.includes('default') && exportsOf.get(file).includes('default')) lines.push(`export { default } from ${JSON.stringify(file + '?original')};`);
  for (const name of named) lines.push(`export const ${name} = base.${name};`);
  if (mine.includes('default')) lines.push(`export default base.${defaultName(file)};`);
  return lines.join('\n');
}

const tsFile = request => {
  for (const candidate of [request + '.ts', path.join(request, 'index.ts')]) if (fs.existsSync(candidate)) return candidate;
  return undefined;
};

const plugin = {
  name: 'bm-pdf-compat',
  setup(build) {
    build.onResolve({ filter: /^bm-pdf-base$/ }, () => ({ path: './index.js', external: true }));
    build.onResolve({ filter: /\?original$/ }, args => ({ path: args.path.slice(0, -'?original'.length), namespace: 'original' }));
    build.onResolve({ filter: /^(src(\/|$)|\.)/ }, args => {
      if (args.namespace === 'shim') return undefined;
      const request = args.path.startsWith('src') ? path.join(source, '..', args.path) : path.resolve(args.resolveDir, args.path);
      const file = tsFile(request);
      if (!file) return undefined;
      return { path: file, namespace: 'upstream' };
    });
    build.onLoad({ filter: /.*/, namespace: 'upstream' }, args => {
      const how = plan(args.path);
      if (how.mode === 'source') return { contents: fs.readFileSync(args.path, 'utf8'), loader: 'ts', resolveDir: path.dirname(args.path) };
      return { contents: shim(args.path, how.mine, how.mode === 'mixed'), loader: 'js', resolveDir: path.dirname(args.path) };
    });
    build.onLoad({ filter: /.*/, namespace: 'original' }, args => ({ contents: fs.readFileSync(args.path, 'utf8'), loader: 'ts', resolveDir: path.dirname(args.path) }));
  },
};

// Every upstream export bm-pdf lacks, reachable through src/index.ts plus the
// modules the upstream tests import directly.
const extraEntries = ['utils/index.ts', 'utils/rng.ts', 'utils/png.ts', 'api/svgPath.ts', 'core/embedders/CMap.ts', 'core/streams/Stream.ts', 'core/streams/DecodeStream.ts', 'core/streams/Ascii85Stream.ts', 'core/streams/AsciiHexStream.ts', 'core/streams/FlateStream.ts', 'core/streams/LZWStream.ts', 'core/streams/RunLengthStream.ts', 'core/structures/PDFPageLeaf.ts', 'core/structures/PDFPageTree.ts'];
const entry = [`export * from 'src/index';`, `export { deflate as __deflate } from 'pako';`, ...extraEntries.map(name => {
  const file = path.join(source, name);
  const module = `src/${name.replace(/\.ts$/, '')}`;
  const lines = [`export * from '${module}';`];
  if (exportsOf.get(file).includes('default')) lines.push(`export { default as ${defaultName(file)} } from '${module}';`);
  return lines.join('\n');
})].join('\n');

(async () => {
const options = format => ({
  stdin: { contents: entry, resolveDir: root, loader: 'ts', sourcefile: 'compat-entry.ts' },
  bundle: true,
  format,
  platform: 'node',
  target: 'node18',
  plugins: [plugin],
  write: false,
  metafile: true,
  legalComments: 'none',
  outfile: path.join(root, 'compat.js'),
  logLevel: 'warning',
});
const result = await esbuild.build(options('cjs'));
const shape = await esbuild.build(options('esm'));
let code = result.outputFiles[0].text;
const allNames = Object.values(shape.metafile.outputs)[0].exports;
const names = allNames.filter(name => !provided.has(name) && !name.startsWith('__')).sort();
// Drop bm-pdf names from the output's export table so the lazy getters in
// index.js only ever see compat objects.
fs.writeFileSync(path.join(root, 'compat.js'), `// Generated by scripts/build-compat.cjs from pdf-lib (MIT, see THIRD_PARTY_NOTICES.md); do not edit.\n${code}`);
fs.writeFileSync(path.join(root, 'compat-names.js'), `// Generated by scripts/build-compat.cjs; do not edit.\n'use strict';\nmodule.exports = ${JSON.stringify(names, null, 0)};\n`);
console.log(`compat.js: ${names.length} names, ${(code.length / 1024).toFixed(0)} KiB`);
})().catch(error => { console.error(error); process.exit(1); });
