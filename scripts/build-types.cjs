'use strict';
// Writes types/: TypeScript declarations for bm-pdf. bm-pdf has pdf-lib
// 1.17.1's API, so its declarations are pdf-lib's own (MIT, see
// THIRD_PARTY_NOTICES.md), copied from the pinned devDependency with three
// changes: @pdf-lib/standard-fonts' declarations are vendored, SaveOptions
// gains bm-pdf's `compress`, and types/browser.d.mts describes the browser
// build's `init()`. Runs before `npm pack` (prepack).
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'types');
const pdfLib = path.join(path.dirname(require.resolve('pdf-lib/package.json')), 'cjs');
const standardFonts = path.join(path.dirname(require.resolve('@pdf-lib/standard-fonts/package.json')), 'lib');
const expectedVersion = '1.17.1';
const version = require('pdf-lib/package.json').version;
if (version !== expectedVersion) throw new Error(`types are built from pdf-lib ${expectedVersion}, found ${version}`);

fs.rmSync(out, { recursive: true, force: true });

function copyDeclarations(from, to, transform = text => text) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyDeclarations(source, target, transform);
    else if (entry.name.endsWith('.d.ts')) {
      fs.mkdirSync(to, { recursive: true });
      const text = fs.readFileSync(source, 'utf8').replace(/\n\/\/# sourceMappingURL=.*\s*$/, '\n');
      fs.writeFileSync(target, transform(text, target));
    }
  }
}

const vendor = path.join(out, 'vendor', 'standard-fonts');
copyDeclarations(standardFonts, vendor);
copyDeclarations(pdfLib, path.join(out, 'pdf-lib'), (text, target) => {
  const relative = path.relative(path.dirname(target), path.join(vendor, 'index')).split(path.sep).join('/');
  return text.replace(/from '@pdf-lib\/standard-fonts'/g, `from '${relative.startsWith('.') ? relative : `./${relative}`}'`);
});

const optionsFile = path.join(out, 'pdf-lib', 'api', 'PDFDocumentOptions.d.ts');
const options = fs.readFileSync(optionsFile, 'utf8');
const saveOptions = 'export interface SaveOptions {\n';
if (!options.includes(saveOptions)) throw new Error('SaveOptions not found in PDFDocumentOptions.d.ts');
fs.writeFileSync(optionsFile, options.replace(saveOptions, `${saveOptions}    /**
     * bm-pdf: Flate-compress the page content drawn with this library, as
     * pdf-lib always does. Smaller files, slightly slower saves. Default:
     * true in the browser build, false in Node.js.
     */
    compress?: boolean;
`));

fs.writeFileSync(path.join(out, 'index.d.ts'), `// bm-pdf has pdf-lib 1.17.1's API; these are pdf-lib's declarations.
export * from './pdf-lib/index';

/**
 * Resolves once the engine is loaded, to the library namespace. The browser
 * build loads its WebAssembly module here (see ./browser.d.ts); in Node.js
 * the engine is ready on import and this resolves at once.
 */
export declare function init(input?: string | URL | Response | BufferSource | WebAssembly.Module, options?: InitOptions): Promise<typeof import('./index')>;

export interface InitOptions {
  /** Browser build: also load the low-level API (see loadLowLevel). */
  lowLevel?: boolean;
}

/**
 * The browser build loads pdf-lib's low-level modules (PDFParser, the
 * embedders, PDFPageLeaf, the PDFAcro* classes, decode streams, utilities)
 * on demand: call this once before using them. The document API does not
 * need it. In Node.js they load on first use and this resolves at once.
 */
export declare function loadLowLevel(): Promise<typeof import('./index')>;
`);
fs.writeFileSync(path.join(out, 'browser.d.mts'), `// The browser build (an ES module): the same exports, usable once init()
// has resolved.
export * from './index.js';

/**
 * Loads the WebAssembly engine once and resolves to the library namespace.
 * \`input\`: the URL of bm-pdf.wasm (default: next to the module), a fetch
 * Response, the module's bytes or a compiled WebAssembly.Module.
 */
import { init, loadLowLevel } from './index.js';
export { init, loadLowLevel };
export default init;
`);

let count = 0;
(function countFiles(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) countFiles(path.join(directory, entry.name));
    else count++;
  }
})(out);
console.log(`types/: ${count} declaration files`);
