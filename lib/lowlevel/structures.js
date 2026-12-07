'use strict';
// pdf-lib's page tree and catalog dictionaries (PDFPageLeaf, PDFPageTree,
// PDFCatalog), written for bm-pdf on top of its PDFDict.

const { PDFName, PDFNumber } = require('../core/primitives.js');
const { PDFArray, PDFDict } = require('../core/collections.js');
const { PDFStream } = require('../core/streams.js');
const { InvalidTargetIndexError, CorruptPageTreeError } = require('../core/errors.js');

const name = PDFName.of;

// First value of `key` found on `node` or one of its ancestors.
function inherited(node, key) {
  let found;
  node.ascend(current => {
    if (!found) found = current.get(key);
  });
  return found;
}

class PDFPageLeaf extends PDFDict {
  static InheritableEntries = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];

  static withContextAndParent(context, parent) {
    const map = new Map([
      [name('Type'), name('Page')],
      [name('Parent'), parent],
      [name('Resources'), context.obj({})],
      [name('MediaBox'), context.obj([0, 0, 612, 792])],
    ]);
    return new PDFPageLeaf(map, context, false);
  }

  static fromMapWithContext(map, context, autoNormalizeCTM = true) { return new PDFPageLeaf(map, context, autoNormalizeCTM); }

  constructor(map, context, autoNormalizeCTM = true) {
    super(map, context);
    this.normalized = false;
    this.autoNormalizeCTM = autoNormalizeCTM;
  }

  clone(context) {
    const copy = PDFPageLeaf.fromMapWithContext(new Map(), context || this.context, this.autoNormalizeCTM);
    this.dict.forEach((value, key) => copy.set(key, value));
    return copy;
  }

  Parent() { return this.lookupMaybe(name('Parent'), PDFDict); }
  Contents() { return this.lookup(name('Contents')); }
  Annots() { return this.lookupMaybe(name('Annots'), PDFArray); }
  BleedBox() { return this.lookupMaybe(name('BleedBox'), PDFArray); }
  TrimBox() { return this.lookupMaybe(name('TrimBox'), PDFArray); }
  ArtBox() { return this.lookupMaybe(name('ArtBox'), PDFArray); }
  Resources() { return this.context.lookupMaybe(inherited(this, name('Resources')), PDFDict); }
  MediaBox() { return this.context.lookup(inherited(this, name('MediaBox')), PDFArray); }
  CropBox() { return this.context.lookupMaybe(inherited(this, name('CropBox')), PDFArray); }
  Rotate() { return this.context.lookupMaybe(inherited(this, name('Rotate')), PDFNumber); }

  getInheritableAttribute(key) { return inherited(this, key); }
  setParent(parentRef) { this.set(name('Parent'), parentRef); }

  addContentStream(contentStreamRef) {
    const contents = this.normalizedEntries().Contents || this.context.obj([]);
    this.set(name('Contents'), contents);
    contents.push(contentStreamRef);
  }

  wrapContentStreams(startStream, endStream) {
    const contents = this.Contents();
    if (!(contents instanceof PDFArray)) return false;
    contents.insert(0, startStream);
    contents.push(endStream);
    return true;
  }

  addAnnot(annotRef) { this.normalizedEntries().Annots.push(annotRef); }

  removeAnnot(annotRef) {
    const { Annots } = this.normalizedEntries();
    const index = Annots.indexOf(annotRef);
    if (index !== undefined) Annots.remove(index);
  }

  setFontDictionary(key, fontDictRef) { this.normalizedEntries().Font.set(key, fontDictRef); }
  newFontDictionaryKey(tag) { return this.normalizedEntries().Font.uniqueKey(tag); }
  newFontDictionary(tag, fontDictRef) {
    const key = this.newFontDictionaryKey(tag);
    this.setFontDictionary(key, fontDictRef);
    return key;
  }

  setXObject(key, xObjectRef) { this.normalizedEntries().XObject.set(key, xObjectRef); }
  newXObjectKey(tag) { return this.normalizedEntries().XObject.uniqueKey(tag); }
  newXObject(tag, xObjectRef) {
    const key = this.newXObjectKey(tag);
    this.setXObject(key, xObjectRef);
    return key;
  }

  setExtGState(key, extGStateRef) { this.normalizedEntries().ExtGState.set(key, extGStateRef); }
  newExtGStateKey(tag) { return this.normalizedEntries().ExtGState.uniqueKey(tag); }
  newExtGState(tag, extGStateRef) {
    const key = this.newExtGStateKey(tag);
    this.setExtGState(key, extGStateRef);
    return key;
  }

  ascend(visitor) {
    visitor(this);
    const parent = this.Parent();
    if (parent) parent.ascend(visitor);
  }

  // Gives the page an array of content streams (optionally wrapped in q/Q),
  // its own Resources with Font, XObject and ExtGState dictionaries, and an
  // Annots array; done once per page object.
  normalize() {
    if (this.normalized) return;
    const { context } = this;
    const contentsRef = this.get(name('Contents'));
    if (context.lookup(contentsRef) instanceof PDFStream) this.set(name('Contents'), context.obj([contentsRef]));
    if (this.autoNormalizeCTM) this.wrapContentStreams(context.getPushGraphicsStateContentStream(), context.getPopGraphicsStateContentStream());
    const resources = context.lookupMaybe(inherited(this, name('Resources')), PDFDict) || context.obj({});
    this.set(name('Resources'), resources);
    for (const key of ['Font', 'XObject', 'ExtGState']) resources.set(name(key), resources.lookupMaybe(name(key), PDFDict) || context.obj({}));
    this.set(name('Annots'), this.Annots() || context.obj([]));
    this.normalized = true;
  }

  normalizedEntries() {
    this.normalize();
    const Resources = this.Resources();
    return {
      Annots: this.Annots(),
      Resources,
      Contents: this.Contents(),
      Font: Resources.lookup(name('Font'), PDFDict),
      XObject: Resources.lookup(name('XObject'), PDFDict),
      ExtGState: Resources.lookup(name('ExtGState'), PDFDict),
    };
  }
}

function changeCount(node, delta) {
  node.ascend(current => current.set(name('Count'), PDFNumber.of(current.Count().asNumber() + delta)));
}

class PDFPageTree extends PDFDict {
  static withContext(context, parent) {
    const map = new Map([[name('Type'), name('Pages')], [name('Kids'), context.obj([])], [name('Count'), context.obj(0)]]);
    if (parent) map.set(name('Parent'), parent);
    return new PDFPageTree(map, context);
  }

  static fromMapWithContext(map, context) { return new PDFPageTree(map, context); }

  Parent() { return this.lookup(name('Parent')); }
  Kids() { return this.lookup(name('Kids'), PDFArray); }
  Count() { return this.lookup(name('Count'), PDFNumber); }

  pushTreeNode(treeRef) { this.Kids().push(treeRef); }
  pushLeafNode(leafRef) { this.insertLeafKid(this.Kids().size(), leafRef); }

  // Inserts `leafRef` as page `targetIndex` of this subtree, updating every
  // Count on the way up. Returns the ref of the node that received it, or
  // undefined when that node is this one.
  insertLeafNode(leafRef, targetIndex) {
    const kids = this.Kids();
    const count = this.Count().asNumber();
    if (targetIndex > count) throw new InvalidTargetIndexError(targetIndex, count);
    let remaining = targetIndex;
    for (let index = 0, size = kids.size(); index < size; index++) {
      if (remaining === 0) {
        this.insertLeafKid(index, leafRef);
        return undefined;
      }
      const kidRef = kids.get(index);
      const kid = this.context.lookup(kidRef);
      if (kid instanceof PDFPageTree) {
        const kidCount = kid.Count().asNumber();
        if (kidCount > remaining) return kid.insertLeafNode(leafRef, remaining) || kidRef;
        remaining -= kidCount;
      }
      if (kid instanceof PDFPageLeaf) remaining -= 1;
    }
    if (remaining === 0) {
      this.insertLeafKid(kids.size(), leafRef);
      return undefined;
    }
    throw new CorruptPageTreeError(targetIndex, 'insertLeafNode');
  }

  // Removes page `targetIndex` of this subtree; with `prune`, page tree
  // nodes left without kids are removed too.
  removeLeafNode(targetIndex, prune = true) {
    const kids = this.Kids();
    const count = this.Count().asNumber();
    if (targetIndex >= count) throw new InvalidTargetIndexError(targetIndex, count);
    let remaining = targetIndex;
    for (let index = 0, size = kids.size(); index < size; index++) {
      const kid = this.context.lookup(kids.get(index));
      if (kid instanceof PDFPageTree) {
        const kidCount = kid.Count().asNumber();
        if (kidCount > remaining) {
          kid.removeLeafNode(remaining, prune);
          if (prune && kid.Kids().size() === 0) kids.remove(index);
          return;
        }
        remaining -= kidCount;
      }
      if (kid instanceof PDFPageLeaf) {
        if (remaining === 0) {
          this.removeKid(index);
          return;
        }
        remaining -= 1;
      }
    }
    throw new CorruptPageTreeError(targetIndex, 'removeLeafNode');
  }

  ascend(visitor) {
    visitor(this);
    const parent = this.Parent();
    if (parent) parent.ascend(visitor);
  }

  // Post-order traversal of the subtree.
  traverse(visitor) {
    const kids = this.Kids();
    for (let index = 0, size = kids.size(); index < size; index++) {
      const kidRef = kids.get(index);
      const kid = this.context.lookup(kidRef);
      if (kid instanceof PDFPageTree) kid.traverse(visitor);
      visitor(kid, kidRef);
    }
  }

  insertLeafKid(index, leafRef) {
    const kids = this.Kids();
    changeCount(this, 1);
    kids.insert(index, leafRef);
  }

  removeKid(index) {
    const kids = this.Kids();
    if (kids.lookup(index) instanceof PDFPageLeaf) changeCount(this, -1);
    kids.remove(index);
  }
}

class PDFCatalog extends PDFDict {
  static withContextAndPages(context, pages) {
    return new PDFCatalog(new Map([[name('Type'), name('Catalog')], [name('Pages'), pages]]), context);
  }

  static fromMapWithContext(map, context) { return new PDFCatalog(map, context); }

  Pages() { return this.lookup(name('Pages'), PDFDict); }
  AcroForm() { return this.lookupMaybe(name('AcroForm'), PDFDict); }
  ViewerPreferences() { return this.lookupMaybe(name('ViewerPreferences'), PDFDict); }

  getAcroForm() {
    const dict = this.AcroForm();
    return dict ? require('./acroform.js').PDFAcroForm.fromDict(dict) : undefined;
  }

  getOrCreateAcroForm() {
    let acroForm = this.getAcroForm();
    if (!acroForm) {
      acroForm = require('./acroform.js').PDFAcroForm.create(this.context);
      this.set(name('AcroForm'), this.context.register(acroForm.dict));
    }
    return acroForm;
  }

  getViewerPreferences() {
    const dict = this.ViewerPreferences();
    return dict ? require('../api/viewer-preferences.js').ViewerPreferences.fromDict(dict) : undefined;
  }

  getOrCreateViewerPreferences() {
    let preferences = this.getViewerPreferences();
    if (!preferences) {
      preferences = require('../api/viewer-preferences.js').ViewerPreferences.create(this.context);
      this.set(name('ViewerPreferences'), this.context.register(preferences.dict));
    }
    return preferences;
  }

  // Inserts `leafRef` as page `index`; returns the ref of its parent node.
  insertLeafNode(leafRef, index) {
    const pagesRef = this.get(name('Pages'));
    return this.Pages().insertLeafNode(leafRef, index) || pagesRef;
  }

  removeLeafNode(index) { this.Pages().removeLeafNode(index); }
}

module.exports = { PDFPageLeaf, PDFPageTree, PDFCatalog };
