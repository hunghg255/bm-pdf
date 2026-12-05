'use strict';
// Browser stand-in for ../binding.js: init() installs the WebAssembly binding
// before the facade modules are first required.
if (!globalThis.__bmPdfBinding) throw new Error('bm-pdf: call init() before using the library');
module.exports = globalThis.__bmPdfBinding;
