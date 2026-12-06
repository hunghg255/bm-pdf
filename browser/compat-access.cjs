'use strict';
// Browser build: pdf-lib's low-level modules (compat.js: parsers, decode
// streams, embedders, page tree classes, utilities) are a separate chunk,
// loaded by loadLowLevel() or init(input, { lowLevel: true }). Until then the
// facade's require('./compat.js') reaches this proxy: page dictionaries read
// as plain PDFDict, Flate encoding uses the engine, and anything else throws
// an error that says what to call.
let loaded;

class LowLevelApiNotLoadedError extends Error {
  constructor(name) {
    super(`bm-pdf: ${name} is part of the low-level pdf-lib API, which the browser build loads on demand. Call \`await loadLowLevel()\` (or \`await init(wasmUrl, { lowLevel: true })\`) first.`);
    this.name = 'LowLevelApiNotLoadedError';
  }
}

function nativeDeflate(bytes) {
  return new Uint8Array(require('./binding.cjs').deflatePdfBytes(bytes));
}

const proxy = new Proxy({}, {
  get(target, name) {
    if (typeof name !== 'string') return undefined;
    if (name === '__available') return loaded !== undefined;
    // One encoder in the browser whatever has loaded, so output does not
    // depend on load order.
    if (name === '__deflate') return nativeDeflate;
    if (loaded === undefined) throw new LowLevelApiNotLoadedError(name);
    return loaded[name];
  },
  has(target, name) { return loaded !== undefined && name in loaded; },
});

// A stand-in for a low-level export before it is loaded: using it throws.
function placeholder(name) {
  const fail = () => { throw new LowLevelApiNotLoadedError(name); };
  return new Proxy(function () {}, {
    get(target, property) {
      if (typeof property !== 'string' || property === 'then' || property === 'toJSON') return undefined;
      if (property === 'name') return name;
      return fail();
    },
    apply: fail,
    construct: fail,
  });
}

module.exports = { proxy, placeholder, set(module) { loaded = module; }, LowLevelApiNotLoadedError };
