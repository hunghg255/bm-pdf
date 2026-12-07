'use strict';
// Cross-compiles the native addon for every published platform into
// prebuilds/<platform>-<arch>/bm-pdf.node (the names lib/native/binding.js looks up).
// Zig cross-compiles all of them from one machine. Linux targets link
// glibc 2.17 so the addon loads on old distributions; x86_64 targets use
// the baseline CPU, so no newer instruction set is required.
// Usage: node scripts/build-prebuilds.cjs [platform-arch...]   (default: all)
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const targets = {
  'linux-x64': 'x86_64-linux-gnu.2.17',
  'linux-arm64': 'aarch64-linux-gnu.2.17',
  'darwin-x64': 'x86_64-macos',
  'darwin-arm64': 'aarch64-macos',
  'win32-x64': 'x86_64-windows-gnu',
  'win32-arm64': 'aarch64-windows-gnu',
};

const root = path.join(__dirname, '..');
const zig = process.env.ZIG || 'zig';
const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(targets);
for (const name of names) {
  const target = targets[name];
  if (!target) throw new Error(`Unknown prebuild: ${name} (known: ${Object.keys(targets).join(', ')})`);
  const prefix = path.join(root, 'zig-out-prebuilds', name);
  execFileSync(zig, ['build', '-Doptimize=ReleaseSafe', '-Dstrip=true', `-Dtarget=${target}`, '-p', prefix], { cwd: root, stdio: 'inherit' });
  const directory = path.join(root, 'prebuilds', name);
  fs.mkdirSync(directory, { recursive: true });
  fs.copyFileSync(path.join(prefix, 'bm-pdf.node'), path.join(directory, 'bm-pdf.node'));
  console.log(`${name}: ${fs.statSync(path.join(directory, 'bm-pdf.node')).size} bytes`);
}
