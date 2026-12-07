'use strict';
// Repeated load/edit/save, custom fonts, images, copyPages and forms in one
// process must not grow the JS heap or external memory (a short version of
// bench/soak.cjs). Runs in a child process with --expose-gc.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const assets = path.join(__dirname, '..', 'reference', 'pdf-lib', 'assets');

const child = `
const { soakIteration } = require(${JSON.stringify(path.join(__dirname, '..', 'bench', 'soak-iteration.cjs'))});
(async () => {
  const wasm = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'native', 'binding.js'))}).wasmMemory !== undefined;
  const measure = async () => { global.gc(); await new Promise(r => setTimeout(r, 20)); global.gc(); return process.memoryUsage(); };
  for (let i = 0; i < 100; i++) await soakIteration(${JSON.stringify(assets)}, i);
  const before = await measure();
  for (let i = 100; i < 400; i++) await soakIteration(${JSON.stringify(assets)}, i);
  const after = await measure();
  process.stdout.write(JSON.stringify({ wasm, heap: after.heapUsed - before.heapUsed, external: after.external - before.external }));
})().catch(error => { console.error(error); process.exit(1); });
`;

test('memory stays flat over repeated document work', { skip: !fs.existsSync(assets) && 'needs reference/pdf-lib', timeout: 300000 }, () => {
  const result = spawnSync(process.execPath, ['--expose-gc', '-e', child], { encoding: 'utf8', env: process.env });
  assert.equal(result.status, 0, result.stderr);
  const { wasm, heap, external } = JSON.parse(result.stdout);
  const mb = value => `${(value / 1048576).toFixed(1)} MB`;
  // 300 iterations allocate several GB in total; anything retained per
  // iteration would show up as tens of MB here.
  assert.ok(heap < 8 * 1048576, `JS heap grew ${mb(heap)} over 300 iterations`);
  // WebAssembly memory only grows: it rises toward the allocator's
  // high-water mark during the first few thousand iterations (about 160 MB
  // after 10,000 in bench/soak.cjs, levelling off), so only the native
  // engine is held to the tight bound.
  assert.ok(external < (wasm ? 48 : 8) * 1048576, `external memory grew ${mb(external)} over 300 iterations`);
});
