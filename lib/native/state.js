'use strict';

// Shared by lib/index.js and api/forms.js: per-document version counters for native
// state (see trackNative in lib/index.js).
const versions = new WeakMap();

// Native memory a document holds, told to the JS engine so that it collects
// dropped documents about as soon as that memory warrants, not only when the
// JS heap grows (copying in the engine allocates little JS). The report is
// withdrawn when `owner` is collected. (Node.js addon only: the WebAssembly
// engine's memory is a JS ArrayBuffer the engine already sees.)
let binding;
let registry;
function reportNativeMemory(owner, bytes) {
  if (registry === undefined) {
    binding = require('./binding');
    registry = !binding.wasmMemory && typeof binding.adjustExternalMemory === 'function' && typeof FinalizationRegistry === 'function'
      ? new FinalizationRegistry(amount => binding.adjustExternalMemory(-amount))
      : null;
  }
  if (!registry || !(bytes >= 1 << 20)) return;
  binding.adjustExternalMemory(bytes);
  registry.register(owner, bytes);
}

// `flushDrawing()` writes queued drawing to its page (set by lib/index.js).
// Loaded documents' input sizes, for reportNativeMemory estimates.
const inputSizes = new WeakMap();

module.exports = { versions, versionOf: native => versions.get(native)?.version, flushDrawing() {}, reportNativeMemory, inputSizes };
