'use strict';
// Runs the engine benchmark built for WebAssembly under Node.js's WASI:
//   zig build bench -Dtarget=wasm32-wasi -Doptimize=ReleaseSmall -p zig-out/bench-wasm
//   node bench/zig/wasi.cjs zig-out/bench-wasm/bin/bench-load-save.wasm --context-copy <file.pdf>
// The last argument is a file; its directory is the only one the module sees.
// (Node 22's V8 occasionally crashes in garbage collection while the module
// grows its memory; rerun when it exits on a signal.)
const { WASI } = require('node:wasi');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const [file, ...args] = process.argv.slice(2);
if (!file || args.length === 0) {
  console.error('usage: node bench/zig/wasi.cjs <bench-load-save.wasm> [mode] <file>');
  process.exit(2);
}
const input = path.resolve(args[args.length - 1]);
const wasi = new WASI({
  version: 'preview1',
  args: ['bench-load-save', ...args.slice(0, -1), `/input/${path.basename(input)}`],
  preopens: { '/input': path.dirname(input) },
  returnOnExit: true,
});
const instance = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(file)), wasi.getImportObject());
process.exitCode = wasi.start(instance);
