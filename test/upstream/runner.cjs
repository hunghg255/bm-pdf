'use strict';

// Runs pdf-lib's own test suite (reference/pdf-lib/tests/**/*.spec.ts) against
// this library: specs are transpiled with esbuild, `src/...` imports resolve to
// bm-pdf's exports, and a small Jest-compatible runtime executes them.
//
//   node test/upstream/runner.cjs [filter] [--verbose] [--json report.json]
//
// Needs the upstream checkout: git clone https://github.com/Hopding/pdf-lib reference/pdf-lib

const fs = require('node:fs');
const path = require('node:path');
const util = require('node:util');
const Module = require('node:module');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..', '..');
const upstream = path.join(root, 'reference', 'pdf-lib');
const library = require(root);

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const jsonAt = args.indexOf('--json');
const jsonPath = jsonAt >= 0 ? args[jsonAt + 1] : undefined;
const filter = args.find((arg, index) => !arg.startsWith('--') && !(jsonAt >= 0 && index === jsonAt + 1));

// ---------------------------------------------------------------- modules

// Deep imports name a default or named export of one upstream module; all of
// them are served from the library's public exports.
function sourceModule(request) {
  const name = path.basename(request);
  return new Proxy({}, {
    get(_, key) {
      if (key === '__esModule') return true;
      if (key === 'default') {
        if (!(name in library)) throw new Error(`bm-pdf does not export ${name} (default export of ${request})`);
        return library[name];
      }
      if (typeof key === 'symbol') return undefined;
      if (!(key in library)) throw new Error(`bm-pdf does not export ${String(key)} (imported from ${request})`);
      return library[key];
    },
    has(_, key) { return key === 'default' || key in library; },
    // esbuild's __toESM copies own enumerable keys for default imports.
    ownKeys() { return ['__esModule', 'default', ...Object.keys(library)]; },
    getOwnPropertyDescriptor(target, key) {
      return { configurable: true, enumerable: true, get: () => this.get(target, key) };
    },
  });
}

const compiled = new Map();
function loadSpec(file) {
  const source = fs.readFileSync(file, 'utf8');
  const { code } = esbuild.transformSync(source, { loader: 'ts', format: 'cjs', target: 'node18', sourcefile: file, sourcemap: 'inline' });
  const module = new Module(file, null);
  module.filename = file;
  module.paths = Module._nodeModulePaths(path.join(root, 'node_modules'));
  const parentRequire = Module.createRequire(path.join(root, 'package.json'));
  const specRequire = request => {
    if (request.startsWith('src/') || request === 'src') return sourceModule(request);
    if (request === 'pako' || request.startsWith('@pdf-lib/')) return Module.createRequire(path.join(root, 'node_modules', 'pdf-lib', 'package.json'))(request);
    return parentRequire(request);
  };
  const wrapper = Module.wrap(code);
  const run = require('node:vm').runInThisContext(wrapper, { filename: file });
  run.call(module.exports, module.exports, specRequire, module, file, path.dirname(file));
  compiled.set(file, module.exports);
}

// ---------------------------------------------------------------- expect

class AssertionError extends Error {}

function typeTag(value) { return Object.prototype.toString.call(value); }

function equals(a, b, strict, seen = new Map()) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return false;
  }
  if (seen.get(a) === b) return true;
  seen.set(a, b);
  if (typeTag(a) !== typeTag(b)) return false;
  if (strict && Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  if (a instanceof Date) return a.getTime() === b.getTime();
  if (a instanceof RegExp) return String(a) === String(b);
  if (ArrayBuffer.isView(a)) {
    if (a.length !== b.length) return false;
    for (let index = 0; index < a.length; index++) if (!Object.is(a[index], b[index])) return false;
    return true;
  }
  if (a instanceof Map) {
    if (a.size !== b.size) return false;
    for (const [key, value] of a) if (!b.has(key) || !equals(value, b.get(key), strict, seen)) return false;
    return true;
  }
  if (a instanceof Set) {
    if (a.size !== b.size) return false;
    for (const value of a) if (!b.has(value)) return false;
    return true;
  }
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let index = 0; index < a.length; index++) {
      if (strict && ((index in a) !== (index in b))) return false;
      if (!equals(a[index], b[index], strict, seen)) return false;
    }
  }
  const keys = object => Object.keys(object).filter(key => strict || object[key] !== undefined);
  const aKeys = keys(a);
  const bKeys = keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key) && !(strict === false && b[key] === undefined && a[key] === undefined)) return false;
    if (!equals(a[key], b[key], strict, seen)) return false;
  }
  return true;
}

const show = value => util.inspect(value, { depth: 4, maxArrayLength: 20, breakLength: 120 });

function thrownMatches(error, expected) {
  if (expected === undefined) return true;
  const message = error && typeof error === 'object' && 'message' in error ? error.message : String(error);
  if (typeof expected === 'string') return message.includes(expected);
  if (expected instanceof RegExp) return expected.test(message);
  if (typeof expected === 'function') return error instanceof expected;
  if (expected instanceof Error) return message === expected.message;
  return false;
}

function expect(actual) {
  const make = negated => {
    const check = (pass, message) => {
      if (pass === negated) throw new AssertionError((negated ? 'not ' : '') + message());
    };
    const matchers = {
      toBe: expected => check(Object.is(actual, expected), () => `expected ${show(actual)} to be ${show(expected)}`),
      toEqual: expected => check(equals(actual, expected, false), () => `expected ${show(actual)} to equal ${show(expected)}`),
      toStrictEqual: expected => check(equals(actual, expected, true), () => `expected ${show(actual)} to strictly equal ${show(expected)}`),
      toBeInstanceOf: expected => check(actual instanceof expected, () => `expected ${show(actual)} to be an instance of ${expected && expected.name}`),
      toBeUndefined: () => check(actual === undefined, () => `expected ${show(actual)} to be undefined`),
      toBeDefined: () => check(actual !== undefined, () => `expected value to be defined`),
      toContain: expected => check(actual != null && (typeof actual === 'string' ? actual.includes(expected) : Array.from(actual).includes(expected)), () => `expected ${show(actual)} to contain ${show(expected)}`),
      toBeCloseTo: (expected, digits = 2) => check(Math.abs(expected - actual) < Math.pow(10, -digits) / 2, () => `expected ${actual} to be close to ${expected}`),
      toBeGreaterThan: expected => check(actual > expected, () => `expected ${actual} > ${expected}`),
      toThrow: expected => {
        let thrown = false;
        let error;
        try { actual(); } catch (caught) { thrown = true; error = caught; }
        check(thrown && thrownMatches(error, expected), () => thrown ? `expected thrown ${show(error)} to match ${show(expected)}` : `expected function to throw ${show(expected)}`);
      },
    };
    matchers.toThrowError = matchers.toThrow;
    return matchers;
  };
  const positive = make(false);
  positive.not = make(true);
  // As in Jest, toThrow after resolves/rejects tests the settled value as
  // the thrown one.
  const settled = rejected => {
    const build = negated => new Proxy({}, {
      get(_, name) {
        if (name === 'not') return build(true);
        return async (...expected) => {
          let value;
          let didReject = false;
          try { value = await actual; } catch (error) { value = error; didReject = true; }
          if (didReject !== rejected) throw new AssertionError(rejected ? `expected promise to reject, it resolved to ${show(value)}` : `expected promise to resolve, it rejected with ${show(value)}`);
          if (name === 'toThrow' || name === 'toThrowError') {
            const pass = rejected && thrownMatches(value, expected[0]);
            if (pass === negated) throw new AssertionError(`${negated ? 'not ' : ''}expected rejection ${show(value)} to match ${show(expected[0])}`);
            return;
          }
          const target = expect(value);
          return (negated ? target.not : target)[name](...expected);
        };
      },
    });
    return build(false);
  };
  Object.defineProperty(positive, 'resolves', { get: () => settled(false) });
  Object.defineProperty(positive, 'rejects', { get: () => settled(true) });
  return positive;
}

function fn(implementation = () => undefined) {
  const mock = function (...callArgs) {
    mock.mock.calls.push(callArgs);
    return implementation.apply(this, callArgs);
  };
  mock.mock = { calls: [] };
  mocks.add(mock);
  return mock;
}
const mocks = new Set();

// ---------------------------------------------------------------- suites

function suite(name, parent) { return { name, parent, children: [], before: [], after: [], beforeEach: [], afterEach: [] }; }
let current;

Object.assign(globalThis, {
  expect,
  jest: { fn, clearAllMocks() { for (const mock of mocks) mock.mock.calls = []; } },
  describe(name, body) {
    const child = suite(name, current);
    current.children.push(child);
    const previous = current;
    current = child;
    try { body(); } finally { current = previous; }
  },
  it(name, body) { current.children.push({ test: true, name, body, parent: current }); },
  beforeAll(body) { current.before.push(body); },
  afterAll(body) { current.after.push(body); },
  beforeEach(body) { current.beforeEach.push(body); },
  afterEach(body) { current.afterEach.push(body); },
});
globalThis.test = globalThis.it;

const titleOf = node => {
  const names = [];
  for (let at = node; at; at = at.parent) if (at.name) names.unshift(at.name);
  return names.join(' > ');
};

async function runSuite(node, results, file) {
  let setupError;
  for (const hook of node.before) {
    try { await hook(); } catch (error) { setupError = error; }
  }
  for (const child of node.children) {
    if (!child.test) { await runSuite(child, results, file); continue; }
    const title = titleOf(child);
    if (setupError) { results.push({ file, title, ok: false, error: `beforeAll failed: ${setupError && setupError.stack}` }); continue; }
    try {
      const chain = [];
      for (let at = node; at; at = at.parent) chain.unshift(at);
      for (const level of chain) for (const hook of level.beforeEach) await hook();
      await child.body();
      for (const level of chain.reverse()) for (const hook of level.afterEach) await hook();
      results.push({ file, title, ok: true });
    } catch (error) {
      results.push({ file, title, ok: false, error: error && error.stack ? error.stack : String(error) });
    }
  }
  for (const hook of node.after) {
    try { await hook(); } catch { /* reported through the tests */ }
  }
}

function specFiles(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...specFiles(full));
    else if (entry.name.endsWith('.spec.ts')) files.push(full);
  }
  return files.sort();
}

process.on('unhandledRejection', error => { console.log(`(unhandled rejection) ${error && error.message}`); });

async function main() {
  process.chdir(upstream);
  const files = specFiles(path.join(upstream, 'tests')).filter(file => !filter || file.includes(filter));
  const results = [];
  for (const file of files) {
    const relative = path.relative(upstream, file);
    const top = suite('', undefined);
    current = top;
    try {
      loadSpec(file);
    } catch (error) {
      // A spec that cannot load (missing export, syntax) counts every case
      // that was registered before the failure, plus one failure for the file.
      results.push({ file: relative, title: '(load)', ok: false, error: error && error.stack ? error.stack : String(error), load: true });
      current = top;
      continue;
    }
    await runSuite(top, results, relative);
  }
  const passed = results.filter(result => result.ok).length;
  const failed = results.filter(result => !result.ok);
  for (const result of failed) {
    console.log(`FAIL ${result.file} :: ${result.title}`);
    if (verbose) console.log('  ' + String(result.error).split('\n').slice(0, 6).join('\n  '));
  }
  const loadFailures = failed.filter(result => result.load).length;
  console.log(`\nupstream cases: ${passed} passed, ${failed.length - loadFailures} failed, ${loadFailures} spec files failed to load (${files.length} files)`);
  if (jsonPath) fs.writeFileSync(path.resolve(root, jsonPath), JSON.stringify(results.map(({ error, ...rest }) => rest), null, 2));
  process.exitCode = failed.length ? 1 : 0;
}

main();
