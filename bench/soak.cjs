'use strict';
// Memory soak: load/edit/save, create with a custom font and images,
// copyPages, form filling and flattening, repeated in one process (as a
// server would). Prints RSS, JS heap and external memory after GC every
// tenth of the run; they should level off, not grow with the iteration count.
//   node --expose-gc bench/soak.cjs [iterations=3000]
// Needs reference/pdf-lib (npm run fetch:references) and @pdf-lib/fontkit.
const fs = require('node:fs');
const path = require('node:path');
const { soakIteration } = require('./soak-iteration.cjs');

if (typeof global.gc !== 'function') throw new Error('run with node --expose-gc');
const iterations = Number(process.argv[2]) || 3000;
const assets = path.join(__dirname, '..', 'reference', 'pdf-lib', 'assets');

(async () => {
  const start = Date.now();
  console.log('iteration\trss MB\theap MB\texternal MB');
  for (let index = 0; index < iterations; index++) {
    await soakIteration(assets, index);
    if (index % Math.max(1, Math.floor(iterations / 10)) === 0 || index === iterations - 1) {
      global.gc();
      await new Promise(resolve => setTimeout(resolve, 20));
      global.gc();
      const memory = process.memoryUsage();
      console.log([index, memory.rss, memory.heapUsed, memory.external].map((value, column) => (column ? (value / 1048576).toFixed(0) : value)).join('\t'));
    }
  }
  console.log(`${iterations} iterations in ${((Date.now() - start) / 1000).toFixed(1)} s`);
})();
