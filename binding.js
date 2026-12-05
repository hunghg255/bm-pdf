'use strict';

// Selects the Zig engine binding:
// - a binding installed by the browser entry (globalThis.__bmPdfBinding),
// - the WebAssembly build through emnapi when BM_PDF_WASM=1 (Node.js),
// - otherwise the native Node-API addon, falling back to WebAssembly when it
//   is not built for this platform.
function loadWasmInNode() {
  const { readFileSync } = require('node:fs');
  const path = require('node:path');
  const { WASI } = require('node:wasi');
  const { instantiateNapiModuleSync } = require('@emnapi/core');
  const { getDefaultContext } = require('@emnapi/runtime');
  const file = process.env.BM_PDF_WASM_PATH || path.join(__dirname, 'dist', 'bm-pdf.wasm');
  const wasi = new WASI({ version: 'preview1' });
  if (typeof wasi.initialize !== 'function') {
    wasi.initialize = instance => { wasi.setMemory(instance.exports.memory); instance.exports._initialize?.(); };
  }
  const { napiModule } = instantiateNapiModuleSync(readFileSync(file), { context: getDefaultContext(), wasi });
  return napiModule.exports;
}

function load() {
  if (globalThis.__bmPdfBinding) return globalThis.__bmPdfBinding;
  if (typeof process !== 'undefined' && process.env && process.env.BM_PDF_WASM === '1') return loadWasmInNode();
  try {
    return require('./zig-out/bm-pdf.node');
  } catch (error) {
    // No native addon for this platform: the portable WebAssembly build works
    // everywhere Node.js has WASI.
    if (error && error.code !== 'MODULE_NOT_FOUND') throw error;
    return loadWasmInNode();
  }
}

module.exports = load();
