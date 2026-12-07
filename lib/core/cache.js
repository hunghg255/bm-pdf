'use strict';

class Cache {
  constructor(populate) { this.populate = populate; this.value = undefined; }
  static populatedBy(populate) { return new Cache(populate); }
  getValue() { return this.value; }
  access() { if (!this.value) this.value = this.populate(); return this.value; }
  invalidate() { this.value = undefined; }
}

module.exports = { Cache };
