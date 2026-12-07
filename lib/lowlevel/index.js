'use strict';
// pdf-lib's low-level classes and functions, written for bm-pdf. lib/index.js
// loads this module on first use of one of its names.

module.exports = {
  ...require('./utils.js'),
  ...require('../core/decode/readers.js'),
  ...require('./structures.js'),
  ...require('./annotations.js'),
  ...require('./acroform.js'),
  ...require('./parsers.js'),
  ...require('./copier.js'),
  ...require('./embedders.js'),
  ...require('./svg-path.js'),
  ...require('./operations.js'),
};
