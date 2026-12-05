'use strict';
// Runs the Node test suite, optionally against the WebAssembly build.
const { spawnSync } = require('node:child_process');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const wasm = process.argv.includes('--wasm');
const dir = path.join(__dirname, '..', 'test');
const files = readdirSync(dir).filter(name => name.endsWith('.test.cjs')).map(name => path.join(dir, name));
const env = { ...process.env, ...(wasm ? { BM_PDF_WASM: '1' } : {}) };
const result = spawnSync(process.execPath, ['--no-warnings', '--test', '--test-concurrency=1', ...files], { stdio: 'inherit', env });
process.exit(result.status ?? 1);
