'use strict';
// Fetches the pinned reference checkouts the build and tests need into
// reference/ (ignored by git): napi-zig (the Zig Node-API binding, a build
// dependency in build.zig.zon) and pdf-lib (its test suite and assets).
// Usage: node scripts/fetch-references.cjs [name...]   (default: all)
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const references = {
  'napi-zig': { url: 'https://github.com/hunghg255/napi-zig', commit: '31c6d4aed9fd4511ab2f4e52c0c99dbb0ff6332f' },
  'pdf-lib': { url: 'https://github.com/Hopding/pdf-lib', commit: '93dd36e85aa659a3bca09867d2d8fac172501fbe' },
};

const root = path.join(__dirname, '..');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' }).trim();

const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(references);
for (const name of names) {
  const reference = references[name];
  if (!reference) throw new Error(`Unknown reference: ${name}`);
  const directory = path.join(root, 'reference', name);
  if (fs.existsSync(path.join(directory, '.git'))) {
    let head = '';
    try { head = git(directory, 'rev-parse', 'HEAD'); } catch {}
    if (head === reference.commit) {
      console.log(`${name}: already at ${reference.commit}`);
      continue;
    }
  } else {
    fs.mkdirSync(directory, { recursive: true });
    git(directory, 'init', '-q');
    git(directory, 'remote', 'add', 'origin', reference.url);
  }
  git(directory, 'fetch', '-q', '--depth', '1', 'origin', reference.commit);
  git(directory, 'checkout', '-q', '--detach', reference.commit);
  console.log(`${name}: ${reference.commit}`);
}
