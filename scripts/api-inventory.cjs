'use strict';

const { createHash } = require('node:crypto');
const { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const relative = file => path.relative(root, file).split(path.sep).join('/');
const sorted = values => [...values].sort((first, second) => first < second ? -1 : first > second ? 1 : 0);
const builtinBoundaries = new Set([Object.prototype, Function.prototype, Array.prototype, Error, Error.prototype, Map.prototype, Set.prototype, Uint8Array.prototype, Object.getPrototypeOf(Uint8Array.prototype)]);

function filesIn(directory, predicate) {
  return sorted(readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? filesIn(file, predicate) : predicate(file) ? [file] : [];
  }));
}

function fingerprint(files) {
  const hash = createHash('sha256');
  for (const file of files) hash.update(relative(file)).update('\0').update(readFileSync(file)).update('\0');
  return hash.digest('hex');
}

function readClasses(source, file) {
  const classes = [];
  const lines = source.split(/\r?\n/);
  let current;
  for (const [index, line] of lines.entries()) {
    const declaration = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?class\s+([\w$]+)(?:\s+extends\s+([\w$]+))?[^\n{]*\{\s*$/.exec(line);
    if (declaration) {
      current = { name: declaration[1], parent: declaration[2] ?? null, file, line: index + 1, members: [] };
      classes.push(current);
      continue;
    }
    if (!current) continue;
    if (line === '}') { current = undefined; continue; }
    const member = /^ {4}((?:(?:private|protected|public|static|readonly|abstract)\s+)*)(?:(get|set)\s+)?([\w$]+)(\??\s*(?:[:(<;]).*)$/.exec(line);
    if (!member || member[3] === 'constructor') continue;
    const modifiers = member[1].trim().split(/\s+/);
    const scope = modifiers.includes('static') ? 'static' : 'instance';
    const visibility = modifiers.includes('private') ? 'private' : modifiers.includes('protected') ? 'protected' : 'public';
    const existing = current.members.find(value => value.name === member[3] && value.scope === scope);
    const signature = { line: index + 1, text: line.trim() };
    if (existing) { existing.signatures.push(signature); continue; }
    current.members.push({ name: member[3], scope, visibility, state: !member[2] && !/^\??\s*[(<]/.test(member[4]) && scope === 'instance', signatures: [signature] });
  }
  return classes;
}

function descriptors(object, inherited) {
  const result = new Map();
  for (let current = object; current && !builtinBoundaries.has(current); current = inherited ? Object.getPrototypeOf(current) : null) {
    for (const name of Object.getOwnPropertyNames(current)) {
      if (name === 'constructor' || result.has(name)) continue;
      result.set(name, Object.getOwnPropertyDescriptor(current, name));
    }
  }
  return result;
}

function kind(value) { return value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value; }
function descriptorKind(descriptor) {
  return !descriptor ? 'absent' : descriptor.get || descriptor.set ? 'accessor' : kind(descriptor.value);
}

function className(value) {
  if (typeof value === 'function') return Object.getOwnPropertyDescriptor(value, 'name')?.value;
  for (let current = value; current && typeof current === 'object'; current = Object.getPrototypeOf(current)) {
    const constructor = Object.getOwnPropertyDescriptor(current, 'constructor');
    if (constructor) return typeof constructor.value === 'function' ? Object.getOwnPropertyDescriptor(constructor.value, 'name')?.value : undefined;
  }
  return undefined;
}

function compareDescriptor(expected, actual) {
  if (!actual) return 'missing';
  const expectedKind = descriptorKind(expected);
  if (expectedKind !== descriptorKind(actual)) return 'shape-mismatch';
  if (expectedKind === 'accessor' && (Boolean(expected.get) !== Boolean(actual.get) || Boolean(expected.set) !== Boolean(actual.set))) return 'shape-mismatch';
  if (!['function', 'object', 'array', 'accessor'].includes(expectedKind) && !Object.is(expected.value, actual.value)) return 'value-mismatch';
  return 'shape-present-unverified';
}

function buildInventory(upstream, native, classList = []) {
  const classes = new Map(classList.map(value => [value.name, value]));
  const exports = sorted(Object.keys(upstream)).map(name => {
    const expected = upstream[name];
    const present = Object.hasOwn(native, name);
    const actual = present ? native[name] : undefined;
    const declaration = classes.get(className(expected));
    const declared = new Map();
    const visited = new Set();
    for (let current = declaration; current && !visited.has(current.name); current = classes.get(current.parent)) {
      visited.add(current.name);
      for (const member of current.members) {
        const key = `${member.scope}.${member.name}`;
        if (!declared.has(key)) declared.set(key, { ...member, file: current.file, inheritedFrom: current === declaration ? null : current.name });
      }
    }
    const expectedStatic = typeof expected === 'function' ? descriptors(expected, true) : new Map();
    const actualStatic = typeof actual === 'function' ? descriptors(actual, true) : new Map();
    for (const ignored of ['length', 'name', 'prototype', 'caller', 'arguments']) { expectedStatic.delete(ignored); actualStatic.delete(ignored); }
    const expectedInstance = typeof expected === 'function' ? descriptors(Object.getOwnPropertyDescriptor(expected, 'prototype')?.value, true) : expected && typeof expected === 'object' ? descriptors(expected, true) : new Map();
    const actualInstance = typeof actual === 'function' ? descriptors(Object.getOwnPropertyDescriptor(actual, 'prototype')?.value, true) : actual && typeof actual === 'object' ? descriptors(actual, true) : new Map();
    const keys = new Set([...declared.keys(), ...[...expectedStatic.keys()].map(key => `static.${key}`), ...[...expectedInstance.keys()].map(key => `instance.${key}`)]);
    const members = sorted(keys).map(key => {
      const separator = key.indexOf('.');
      const scope = key.slice(0, separator);
      const memberName = key.slice(separator + 1);
      const info = declared.get(key);
      const expectedMember = (scope === 'static' ? expectedStatic : expectedInstance).get(memberName);
      const actualMember = (scope === 'static' ? actualStatic : actualInstance).get(memberName);
      const status = !present ? 'missing-export' : info?.state && !expectedMember ? 'instance-state-uninspected' : expectedMember ? compareDescriptor(expectedMember, actualMember) : 'declaration-uninspected';
      return {
        name: memberName, scope, visibility: info?.visibility ?? 'runtime-only',
        expectedKind: descriptorKind(expectedMember), actualKind: descriptorKind(actualMember), status,
        declaration: info ? { file: info.file, inheritedFrom: info.inheritedFrom, signatures: info.signatures } : null,
      };
    });
    return {
      name, expectedKind: kind(expected), actualKind: present ? kind(actual) : 'absent',
      status: present ? compareDescriptor({ value: expected }, { value: actual }) : 'missing',
      declaration: declaration ? { file: declaration.file, line: declaration.line } : null, members,
    };
  });
  const counts = values => Object.fromEntries(sorted(new Set(values)).map(status => [status, values.filter(value => value === status).length]));
  const members = exports.flatMap(value => value.members);
  return {
    scope: 'Runtime exports, library-owned runtime members and emitted class declarations; shape presence is NOT behavior parity. Built-in base-class members and symbol keys are excluded. Instance state is not inspected by constructing objects. Type-only exports, full signatures/options and individual upstream test cases still require audit.',
    summary: { exports: exports.length, exportStatuses: counts(exports.map(value => value.status)), members: members.length, memberStatuses: counts(members.map(value => value.status)), declaredPublicMembers: members.filter(value => value.visibility === 'public').length },
    exports,
  };
}

function createInventory() {
  const packageFile = require.resolve('pdf-lib/package.json');
  const upstreamRoot = path.dirname(packageFile);
  const declarationFiles = filesIn(path.join(upstreamRoot, 'cjs'), file => file.endsWith('.d.ts'));
  const classes = declarationFiles.flatMap(file => readClasses(readFileSync(file, 'utf8'), relative(file)));
  const upstreamTests = filesIn(path.join(root, 'reference/pdf-lib/tests'), file => file.endsWith('.spec.ts'));
  const nativeTests = filesIn(path.join(root, 'test'), file => file.endsWith('.test.cjs'));
  const inventory = buildInventory(require('pdf-lib'), require(root), classes);
  return {
    schemaVersion: 1,
    oracle: { name: 'pdf-lib', version: JSON.parse(readFileSync(packageFile, 'utf8')).version, declarationFiles: declarationFiles.length, declarationSha256: fingerprint(declarationFiles), classes: classes.length },
    ...inventory,
    tests: {
      scope: 'File inventory only. No upstream suite or case is considered ported merely because a file or symbol is mentioned by a native test.',
      upstream: upstreamTests.map(file => ({ file: relative(file), sha256: createHash('sha256').update(readFileSync(file)).digest('hex'), status: 'port-coverage-unreviewed' })),
      native: nativeTests.map(file => relative(file)),
    },
    extraNativeExports: sorted(Object.keys(require(root)).filter(name => !Object.hasOwn(require('pdf-lib'), name))),
  };
}

function markdown(inventory) {
  const lines = [
    '# Upstream Runtime API Inventory', '',
    'Generated by `npm run api:inventory`. Check freshness with `npm run api:check`.', '',
    `Oracle: ${inventory.oracle.name} ${inventory.oracle.version}; ${inventory.oracle.declarationFiles} declaration files, ${inventory.oracle.classes} class declarations.`, '',
    inventory.scope, '',
    '**No row in this inventory proves behavior parity.** Present methods may reject',
    'supported options, use incomplete wrappers or have incorrect semantics. Missing',
    'exports and all unverified/uninspected rows remain completion work. Runtime-only',
    'members include compiled private/protected helpers and are not all public API.', '',
    'Member totals count inherited members once per exported surface, not once per',
    'unique implementation. Symbols and built-in base-class members are excluded.', '',
    '## Totals', '',
    `- Exports: ${inventory.summary.exports}; ${Object.entries(inventory.summary.exportStatuses).map(([status, count]) => `${status}: ${count}`).join('; ')}.`,
    `- Members: ${inventory.summary.members}; declared public members: ${inventory.summary.declaredPublicMembers}.`,
    ...Object.entries(inventory.summary.memberStatuses).map(([status, count]) => `- Member ${status}: ${count}.`),
    `- Upstream test files: ${inventory.tests.upstream.length}; native Node test files: ${inventory.tests.native.length}.`, '',
    '## Export Matrix', '',
    '| Export | Shape Status | Public Members | Missing Public Members | Uninspected Public Members |',
    '| --- | --- | ---: | ---: | ---: |',
  ];
  for (const entry of inventory.exports) {
    const members = entry.members.filter(member => member.visibility === 'public');
    lines.push(`| \`${entry.name}\` | ${entry.status} | ${members.length} | ${members.filter(member => ['missing', 'missing-export'].includes(member.status)).length} | ${members.filter(member => member.status.endsWith('uninspected')).length} |`);
  }
  lines.push('', '## Detailed Evidence And Remaining Gates', '',
    '`API_INVENTORY.json` contains a row for every discovered member, declaration',
    'locations/overloads, descriptor kinds, inherited ownership and all upstream',
    'test-file paths/fingerprints. No methods, getters or arbitrary constructors are',
    'called during member reflection. Declaration scanning targets the installed',
    'oracle\'s emitted class-member layout; it is not a TypeScript type checker.', '',
    'Still required: behavioral evidence per supported member/options, type-only',
    'exports and signature compatibility, instance-field validation, case-by-case',
    'upstream test mapping, native/browser/platform verification, and every remaining',
    'completion gate in `ROADMAP.md`. This inventory does not narrow that scope.', '');
  return lines.join('\n');
}

function main(args) {
  if (args.some(arg => arg !== '--check')) throw new Error('Usage: node scripts/api-inventory.cjs [--check]');
  const inventory = createInventory();
  const artifacts = new Map([
    ['docs/API_INVENTORY.json', JSON.stringify(inventory, null, 2) + '\n'],
    ['docs/API_INVENTORY.md', markdown(inventory)],
  ]);
  for (const [file, contents] of artifacts) {
    const target = path.join(root, file);
    if (args.includes('--check')) {
      if (!existsSync(target) || readFileSync(target, 'utf8') !== contents) throw new Error(`${file} is stale; run npm run api:inventory`);
    } else {
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, contents);
    }
  }
  process.stdout.write(JSON.stringify(inventory.summary, null, 2) + '\n');
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { readClasses, buildInventory, createInventory, markdown };
