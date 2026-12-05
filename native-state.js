'use strict';

// Shared by index.js and forms.js: per-document version counters for native
// state (see trackNative in index.js).
const versions = new WeakMap();
module.exports = { versions, versionOf: native => versions.get(native)?.version };
