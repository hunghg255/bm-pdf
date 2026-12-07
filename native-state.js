'use strict';

// Shared by index.js and forms.js: per-document version counters for native
// state (see trackNative in index.js).
const versions = new WeakMap();
// `flushDrawing()` writes queued drawing to its page (set by index.js).
module.exports = { versions, versionOf: native => versions.get(native)?.version, flushDrawing() {} };
