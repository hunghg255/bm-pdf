'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { readClasses, buildInventory, createInventory, markdown } = require('../scripts/api-inventory.cjs');

test('class declaration inventory preserves overloads, visibility and inherited ownership', () => {
  const classes = readClasses(`declare class Base {
    static create: () => Base;
    readonly value: number;
    protected helper(): void;
    private storage;
    constructor();
    lookup(value: number): number;
    lookup(value: string): string;
}
export default class Child extends Base {
    readonly nested: {
        ignored: string;
    };
    get size(): number;
    set size(value: number);
    run<T>(value: T): T;
}`, 'fixture.d.ts');
  assert.equal(classes.length, 2);
  assert.equal(classes[1].parent, 'Base');
  assert.equal(classes[0].members.find(member => member.name === 'lookup').signatures.length, 2);
  assert.equal(classes[0].members.find(member => member.name === 'storage').visibility, 'private');
  assert.equal(classes[0].members.find(member => member.name === 'helper').visibility, 'protected');
  assert.equal(classes[0].members.find(member => member.name === 'create').scope, 'static');
  assert.equal(classes[1].members.find(member => member.name === 'size').state, false);
  assert.equal(classes[1].members.find(member => member.name === 'size').signatures.length, 2);
  assert.equal(classes[1].members.find(member => member.name === 'run').state, false);
  assert.equal(classes[1].members.find(member => member.name === 'nested').state, true);
  assert.equal(classes[1].members.some(member => member.name === 'ignored'), false);
});

test('runtime audit distinguishes absent exports, falsey values, mismatches and presence without claiming parity', () => {
  const report = buildInventory({ missing: false, empty: undefined, mismatch: 0, shape: () => 1 }, { empty: undefined, mismatch: 1, shape: () => { throw new Error('Not invoked'); }, extra: true });
  const status = name => report.exports.find(value => value.name === name).status;
  assert.equal(status('missing'), 'missing');
  assert.equal(status('empty'), 'shape-present-unverified');
  assert.equal(status('mismatch'), 'value-mismatch');
  assert.equal(status('shape'), 'shape-present-unverified');
  assert.equal(report.summary.exports, 4);
  assert.match(report.scope, /NOT behavior parity/);
});

test('audit reflects inherited static and prototype methods without constructing objects', () => {
  class Base {
    static create() {}
    inherited() {}
  }
  class Child extends Base {
    constructor() { throw new Error('Must not construct'); }
    own() {}
  }
  class Partial { own() {} }
  const classes = readClasses(`declare class Base {
    static create: () => Base;
    inherited(): void;
}
declare class Child extends Base {
    readonly state: string;
    own(): void;
}`, 'fixture.d.ts');
  const report = buildInventory({ Child }, { Child: Partial }, classes);
  const member = name => report.exports[0].members.find(value => value.name === name);
  assert.equal(member('create').status, 'missing');
  assert.equal(member('create').declaration.inheritedFrom, 'Base');
  assert.equal(member('inherited').status, 'missing');
  assert.equal(member('own').status, 'shape-present-unverified');
  assert.equal(member('state').status, 'instance-state-uninspected');
});

test('member inspection does not execute static, prototype or constructor accessors', () => {
  class Accessors {
    static get danger() { throw new Error('Static getter executed'); }
    get danger() { throw new Error('Prototype getter executed'); }
  }
  const singleton = Object.defineProperty({}, 'constructor', { get() { throw new Error('Constructor getter executed'); } });
  const report = buildInventory({ Accessors, singleton }, { Accessors, singleton });
  assert.equal(report.exports.find(value => value.name === 'Accessors').members.filter(value => value.expectedKind === 'accessor').length, 2);
  class SetterOnly { set danger(value) { throw new Error('Setter executed'); } }
  const mismatch = buildInventory({ Accessors }, { Accessors: SetterOnly });
  assert.equal(mismatch.exports[0].members.find(value => value.name === 'danger' && value.scope === 'instance').status, 'shape-mismatch');
});

test('runtime members exclude built-in base classes and explicitly leave instance state uninspected', () => {
  class WrappedError extends Error { custom() {} }
  const report = buildInventory({ WrappedError, array: ['value'] }, { WrappedError, array: ['value'] });
  assert.equal(report.exports.find(value => value.name === 'WrappedError').members.some(member => member.name === 'captureStackTrace'), false);
  assert.equal(report.exports.find(value => value.name === 'array').members.some(member => member.name === 'push'), false);
  assert.ok(report.exports.find(value => value.name === 'array').members.some(member => member.name === '0'));
});

test('generated inventory covers every oracle export and retains unreviewed upstream test files', () => {
  const inventory = createInventory();
  const upstream = require('pdf-lib');
  const native = require('..');
  assert.equal(inventory.oracle.version, '1.17.1');
  assert.deepEqual(inventory.exports.map(value => value.name), Object.keys(upstream).sort());
  assert.equal(inventory.summary.exports, Object.keys(upstream).length);
  assert.equal(inventory.summary.exportStatuses.missing ?? 0, Object.keys(upstream).filter(name => !Object.hasOwn(native, name)).length);
  assert.equal(Object.values(inventory.summary.memberStatuses).reduce((sum, value) => sum + value, 0), inventory.summary.members);
  assert.ok(inventory.tests.upstream.length > 0);
  assert.ok(inventory.tests.upstream.every(value => value.status === 'port-coverage-unreviewed' && /^[a-f0-9]{64}$/.test(value.sha256)));
  const document = inventory.exports.find(value => value.name === 'PDFDocument');
  assert.equal(document.members.find(value => value.name === 'context').status, 'instance-state-uninspected');
  assert.equal(document.members.find(value => value.name === 'embedAll').visibility, 'private');
  assert.equal(document.members.find(value => value.name === 'findPageForAnnotationRef').status, 'shape-present-unverified');
  assert.equal(inventory.exports.flatMap(value => value.members).filter(value => value.visibility === 'public' && value.status === 'declaration-uninspected').length, 0);
});

test('checked-in API matrix is deterministic and current', () => {
  const inventory = createInventory();
  assert.ok(readFileSync('docs/API_INVENTORY.json', 'utf8') === JSON.stringify(inventory, null, 2) + '\n', 'Run npm run api:inventory');
  assert.ok(readFileSync('docs/API_INVENTORY.md', 'utf8') === markdown(inventory), 'Run npm run api:inventory');
});
