'use strict';

// Selects the Zig engine binding:
// - a binding installed by the browser entry (globalThis.__bmPdfBinding),
// - the WebAssembly build through emnapi when BM_PDF_WASM=1 (Node.js),
// - otherwise the native Node-API addon, falling back to WebAssembly when it
//   is not built for this platform.
// The only WASI call the engine may make (std's hash/random seeding in safe
// builds); everything else goes through Node-API.
function wasiRandom(getMemory) {
  return {
    random_get(pointer, length) {
      const bytes = new Uint8Array(getMemory().buffer, pointer, length);
      for (let offset = 0; offset < length; offset += 65536) globalThis.crypto.getRandomValues(bytes.subarray(offset, Math.min(length, offset + 65536)));
      return 0;
    },
  };
}

function loadWasmInNode() {
  const { readFileSync } = require('node:fs');
  const path = require('node:path');
  const packageRoot = path.join(__dirname, '..', '..');
  const { instantiateNapiModuleSync } = require('@emnapi/core');
  const { getDefaultContext } = require('@emnapi/runtime');
  const file = process.env.BM_PDF_WASM_PATH || path.join(packageRoot, 'dist', 'bm-pdf.wasm');
  // The module only needs emnapi's WASI shims (as in browsers), so node:wasi
  // and its experimental-feature warning are not involved.
  let memory;
  const { napiModule } = instantiateNapiModuleSync(readFileSync(file), {
    context: getDefaultContext(),
    overwriteImports(imports) { imports.wasi_snapshot_preview1 = wasiRandom(() => memory); return imports; },
    beforeInit({ instance }) {
      memory = instance.exports.memory;
      if (typeof instance.exports._initialize === 'function') instance.exports._initialize();
    },
  });
  // lib/index.js writes packed drawing options straight into linear memory.
  Object.defineProperty(napiModule.exports, 'wasmMemory', { value: memory });
  return napiModule.exports;
}

// A local build (zig-out, from `npm run build`) first, then the prebuilt
// addon the package ships for this platform (prebuilds/<platform>-<arch>).
// Linux prebuilds link glibc; on musl they fail to load and the caller
// falls back to WebAssembly.
function requireNative() {
  const fs = require('node:fs');
  const path = require('node:path');
  const packageRoot = path.join(__dirname, '..', '..');
  const local = path.join(packageRoot, 'zig-out', 'bm-pdf.node');
  if (fs.existsSync(local)) return require(local);
  return require(path.join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, 'bm-pdf.node'));
}

function load() {
  if (globalThis.__bmPdfBinding) return globalThis.__bmPdfBinding;
  if (typeof process !== 'undefined' && process.env && process.env.BM_PDF_WASM === '1') return loadWasmInNode();
  try {
    return requireNative();
  } catch (error) {
    // No usable native addon (not built, or built for another platform/ABI):
    // the portable WebAssembly build works everywhere Node.js has WASI.
    // BM_PDF_WASM=0 requires the native addon and reports its load error.
    if (typeof process !== 'undefined' && process.env && process.env.BM_PDF_WASM === '0') throw error;
    return loadWasmInNode();
  }
}

// Native failures get readable messages and pdf-lib's error classes.
module.exports = require('./errors').wrapBinding(load());
