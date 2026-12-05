'use strict';

// Selects the Zig engine binding:
// - a binding installed by the browser entry (globalThis.__bmPdfBinding),
// - the WebAssembly build through emnapi when BM_PDF_WASM=1 (Node.js),
// - otherwise the native Node-API addon, falling back to WebAssembly when it
//   is not built for this platform.
function loadWasmInNode() {
  const { readFileSync } = require('node:fs');
  const path = require('node:path');
  const { instantiateNapiModuleSync } = require('@emnapi/core');
  const { getDefaultContext } = require('@emnapi/runtime');
  const file = process.env.BM_PDF_WASM_PATH || path.join(__dirname, 'dist', 'bm-pdf.wasm');
  // The module only needs emnapi's WASI shims (as in browsers), so node:wasi
  // and its experimental-feature warning are not involved.
  const { napiModule } = instantiateNapiModuleSync(readFileSync(file), {
    context: getDefaultContext(),
    beforeInit({ instance }) { if (typeof instance.exports._initialize === 'function') instance.exports._initialize(); },
  });
  return napiModule.exports;
}

function load() {
  if (globalThis.__bmPdfBinding) return globalThis.__bmPdfBinding;
  if (typeof process !== 'undefined' && process.env && process.env.BM_PDF_WASM === '1') return loadWasmInNode();
  try {
    return require('./zig-out/bm-pdf.node');
  } catch (error) {
    // No usable native addon (not built, or built for another platform/ABI):
    // the portable WebAssembly build works everywhere Node.js has WASI.
    // BM_PDF_WASM=0 requires the native addon and reports its load error.
    if (typeof process !== 'undefined' && process.env && process.env.BM_PDF_WASM === '0') throw error;
    return loadWasmInNode();
  }
}

module.exports = load();
