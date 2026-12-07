'use strict';
// Browser stand-in for ../lib/native/binding.js: init() installs the WebAssembly binding
// before the facade modules are first required.
if (!globalThis.__bmPdfBinding) throw new Error('bm-pdf: call init() before using the library');
module.exports = require('../lib/native/errors.js').wrapBinding(globalThis.__bmPdfBinding);
// In browsers, save() Flate-compresses drawn page content unless
// `compress: false` is passed: saved files usually go over the network.
module.exports.compressByDefault = true;
