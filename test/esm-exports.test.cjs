'use strict';
// Named ESM imports must see every name the package exports eagerly (the
// low-level names load on first use and are reached through the default
// export): see the never-run assignment at the end of lib/index.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('ESM named imports see every eagerly exported name', async () => {
  const entry = path.join(__dirname, '..', 'lib', 'index.js');
  const lazy = new Set(require('../lib/lowlevel/names.js'));
  const expected = Object.keys(require(entry)).filter(name => !lazy.has(name)).sort();
  const namespace = await import(pathToFileURL(entry).href);
  const missing = expected.filter(name => !(name in namespace));
  assert.deepEqual(missing, [], 'add these names to the assignment at the end of lib/index.js');
  for (const name of expected) assert.equal(namespace[name], require(entry)[name], name);
});
