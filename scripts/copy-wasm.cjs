'use strict';
const { mkdirSync, copyFileSync } = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
mkdirSync(path.join(root, 'dist'), { recursive: true });
copyFileSync(path.join(root, 'zig-out-wasm', 'bm-pdf.wasm'), path.join(root, 'dist', 'bm-pdf.wasm'));
