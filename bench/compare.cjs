'use strict';
// Runs every engine in its own process and prints a comparison table.
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const runs = process.argv[2] || '5';
const engines = ['pdf-lib', 'native', 'wasm'];
const data = {};
for (const engine of engines) {
  process.stderr.write(`running ${engine}...\n`);
  data[engine] = JSON.parse(execFileSync(process.execPath, ['--max-old-space-size=4096', path.join(__dirname, 'run-node.cjs'), engine, runs], { encoding: 'utf8', maxBuffer: 1 << 24 }).trim().split('\n').pop());
}
const ms = value => (value >= 100 ? value.toFixed(0) : value.toFixed(1));
const kb = bytes => `${(bytes / 1024).toFixed(0)} KB`;
const rows = [['Scenario', 'pdf-lib', 'bm-pdf native', 'bm-pdf wasm', 'native speedup', 'wasm speedup', 'size pdf-lib / bm-pdf']];
for (const name of Object.keys(data['pdf-lib'].results)) {
  const [base, nat, wasm] = engines.map(engine => data[engine].results[name]);
  const cell = r => (r.error ? `error: ${r.error.slice(0, 40)}` : `${ms(r.median)} ms`);
  const speed = r => (r.error || base.error ? '-' : `${(base.median / r.median).toFixed(1)}x`);
  rows.push([name, cell(base), cell(nat), cell(wasm), speed(nat), speed(wasm), base.error || nat.error ? '-' : `${kb(base.size)} / ${kb(nat.size)}`]);
}
rows.push(['module load', `${ms(data['pdf-lib'].loadMs)} ms`, `${ms(data.native.loadMs)} ms`, `${ms(data.wasm.loadMs)} ms`, '', '', '']);
rows.push(['peak RSS', ...engines.map(engine => `${data[engine].maxRssMB.toFixed(0)} MB`), '', '', '']);
console.log(rows.map((row, index) => `| ${row.join(' | ')} |${index === 0 ? `\n|${row.map(() => '---').join('|')}|` : ''}`).join('\n'));
