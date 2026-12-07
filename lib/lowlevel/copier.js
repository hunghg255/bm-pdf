'use strict';
// pdf-lib's PDFObjectCopier: deep-copies objects from one context into
// another, following references and copying each source object once.

const { PDFName, PDFRef } = require('../core/primitives.js');
const { PDFArray, PDFDict } = require('../core/collections.js');
const { PDFStream } = require('../core/streams.js');
const { PDFPageLeaf } = require('./structures.js');

let sessions = 0;
const parentKey = PDFName.of('Parent');
let inheritable;
const inheritableKeys = () => (inheritable ??= PDFPageLeaf.InheritableEntries.map(entry => PDFName.of(entry)));

class PDFObjectCopier {
  static for(src, dest) { return new PDFObjectCopier(src, dest); }

  constructor(src, dest) {
    this.src = src;
    this.dest = dest;
    this.traversedObjects = new Map(); // source object or ref -> copy
    this.copy = this.copy.bind(this);
    // Between two documents, references are copied by the engine: the same
    // objects, numbered in the same order, without building each source
    // object in JS.
    this.session = src && typeof src._copiesNativelyTo === 'function' && src._copiesNativelyTo(dest) ? ++sessions : 0;
  }

  // References first: most values copied are references.
  copy(object) {
    if (object instanceof PDFRef) return this.copyPDFIndirectObject(object);
    if (object instanceof PDFDict) return object instanceof PDFPageLeaf ? this.copyPDFPage(object) : this.copyPDFDict(object);
    if (object instanceof PDFArray) return this.copyPDFArray(object);
    if (object instanceof PDFStream) return this.copyPDFStream(object);
    return object.clone();
  }

  // A page is copied without its parent: inherited entries are copied onto
  // it instead.
  copyPDFPage(originalPage) {
    // A page read from the source and not edited since: the engine copies
    // everything its entries reach in one call, and the references below
    // find their copies without asking for each.
    if (this.session) {
      const references = this.src._copyPageNatively(this.dest, this.session, originalPage);
      if (references) {
        const traversed = this.traversedObjects;
        for (let index = 0; index < references.length; index += 3) {
          const source = PDFRef.of(references[index], references[index + 1]);
          if (!traversed.has(source)) traversed.set(source, PDFRef.of(references[index + 2], 0));
        }
      }
    }
    // pdf-lib clones the page, adds the inherited entries it lacks, removes
    // /Parent and copies that clone; the clone is new, so the copy of it is
    // made here directly (the same entries, in the same order).
    // One walk up the tree finds every inherited entry the page lacks (the
    // first value of each, as getInheritableAttribute would); none when it
    // has them all.
    let found;
    for (const key of inheritableKeys()) if (!originalPage.get(key)) (found ??= new Map()).set(key, undefined);
    if (found) {
      originalPage.ascend(node => {
        found.forEach((value, key) => { if (value === undefined) { const inherited = node.get(key); if (inherited) found.set(key, inherited); } });
      });
    }
    // Each value is copied where the clone has it: inherited values in
    // place of a null entry, else after the page's own.
    const copy = originalPage.clone(this.dest);
    const map = copy.dict;
    map.delete(parentKey);
    map.forEach((value, key) => {
      const inherited = found?.get(key);
      map.set(key, this.copy(inherited ?? value));
    });
    if (found) found.forEach((value, key) => { if (value !== undefined && !map.has(key)) map.set(key, this.copy(value)); });
    return copy;
  }

  copyPDFDict(original) {
    const known = this.traversedObjects.get(original);
    if (known !== undefined) return known;
    // A plain dictionary is filled in one pass; others are cloned (their
    // class's clone) and their values replaced.
    const plain = original.constructor === PDFDict;
    const copy = plain ? PDFDict.withContext(this.dest) : original.clone(this.dest);
    this.traversedObjects.set(original, copy);
    if (plain) {
      const map = copy.dict;
      original.dict.forEach((value, key) => map.set(key, this.copy(value)));
    } else original.dict.forEach((value, key) => copy.set(key, this.copy(value)));
    return copy;
  }

  copyPDFArray(original) {
    const known = this.traversedObjects.get(original);
    if (known !== undefined) return known;
    const items = original.array;
    if (original.constructor === PDFArray) {
      const copy = PDFArray.withContext(this.dest);
      this.traversedObjects.set(original, copy);
      const target = copy.array;
      for (let index = 0; index < items.length; index++) target.push(this.copy(items[index]));
      return copy;
    }
    const copy = original.clone(this.dest);
    this.traversedObjects.set(original, copy);
    for (let index = 0; index < items.length; index++) copy.set(index, this.copy(items[index]));
    return copy;
  }

  copyPDFStream(original) {
    const known = this.traversedObjects.get(original);
    if (known !== undefined) return known;
    const copy = original.clone(this.dest);
    this.traversedObjects.set(original, copy);
    original.dict.dict.forEach((value, key) => copy.dict.set(key, this.copy(value)));
    return copy;
  }

  copyPDFIndirectObject(ref) {
    const known = this.traversedObjects.get(ref);
    if (known !== undefined) return known;
    if (this.session) {
      const copied = this.src._copyNatively(this.dest, this.session, ref);
      this.traversedObjects.set(ref, copied);
      return copied;
    }
    const newRef = this.dest.nextRef();
    this.traversedObjects.set(ref, newRef);
    const value = this.src.lookup(ref);
    if (value) this.dest.assign(newRef, this.copy(value));
    return newRef;
  }
}

module.exports = { PDFObjectCopier };
