# bm-pdf

Create and modify PDF documents in Node.js and browsers, with
[pdf-lib](https://github.com/Hopding/pdf-lib)'s API and a PDF engine written in Zig.

[Documentation](https://hunghg255.github.io/bm-pdf/docs.html) ·
[Playground](https://hunghg255.github.io/bm-pdf/playground.html) ·
[Benchmarks](bench/RESULTS.md)

- **pdf-lib's API.** The same classes, functions and options as pdf-lib 1.17.1,
  and its TypeScript declarations. pdf-lib's own test suite (620 tests) runs
  against bm-pdf in CI and passes.
- **Fast.** With the same default save options as pdf-lib (object streams,
  compressed content) and files of about the same size, the native engine is
  roughly 7–100 times faster than pdf-lib on the
  [benchmark scenarios](bench/RESULTS.md) (creating, loading, editing, copying
  pages, filling and flattening forms), the WebAssembly engine 4–60 times, and
  4.5–43 times in Chromium. `save({ useObjectStreams: false, compress: false })`
  is faster still, at the cost of larger files.
- **Runs everywhere.** Prebuilt native addons for Linux, macOS and Windows on
  x64 and arm64; a WebAssembly build for every other Node.js platform and for
  browsers. In a browser the whole API downloads about 400 KB gzipped
  (108 KB JavaScript, 297 KB WebAssembly; pdf-lib is 202 KB). Nothing is
  compiled at install time.

## Install

```sh
npm install bm-pdf
npm install @pdf-lib/fontkit   # only for custom (TTF/OTF) fonts, as with pdf-lib
```

Node.js 18.17 or later. Browsers need WebAssembly and ES modules.

## Use

```js
const { PDFDocument, StandardFonts, rgb } = require('bm-pdf'); // or: import { … } from 'bm-pdf'
const fs = require('node:fs/promises');

const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
const page = doc.addPage([612, 792]);
page.drawText('Hello, world', { x: 50, y: 700, size: 24, font, color: rgb(0, 0.4, 0.7) });
await fs.writeFile('hello.pdf', await doc.save());
```

Loading and editing an existing file, forms, images, custom fonts, page copying,
attachments and the rest of pdf-lib's API work as in pdf-lib; the
[examples](https://hunghg255.github.io/bm-pdf/docs.html#examples) cover the
common tasks, and each opens in the playground.

### Browsers and bundlers

In browsers the engine is a WebAssembly module. Call `init()` once before using
the library:

```js
import init, { PDFDocument } from 'bm-pdf'; // bundlers pick the browser build

await init(); // fetches bm-pdf.wasm next to the module
const doc = await PDFDocument.create();
```

pdf-lib's low-level classes (`PDFParser`, the embedders, `PDFPageLeaf`, the
`PDFAcro*` classes, decode streams, utilities) are bm-pdf's own code and part
of the same module, usable as soon as `init()` resolves. `loadLowLevel()`,
which earlier versions needed, still exists and only waits for `init()`.

If your bundler moves assets, pass the URL of `bm-pdf/bm-pdf.wasm` it gives you:
`await init(new URL('bm-pdf/bm-pdf.wasm', import.meta.url))`. `init()` also
accepts a `Response`, the module's bytes or a compiled `WebAssembly.Module`.
Without a bundler, import `dist/bm-pdf.browser.min.mjs` from a CDN or your server.

In Node.js there is nothing to initialize (`init()` exists there too and
resolves at once). `BM_PDF_WASM=1` forces the WebAssembly engine,
`BM_PDF_WASM=0` requires the native addon.

## Moving from pdf-lib

Replace `pdf-lib` with `bm-pdf` in your imports; in browser code, `await init()`
once. Differences to know about:

- **Saved files** are written as pdf-lib writes them by default: objects in
  object streams, drawn page content Flate-compressed with the same zlib
  settings, so files come out about the same size. `useObjectStreams: false`
  writes a classic cross-reference table; `compress: false` (a bm-pdf option)
  leaves drawn content uncompressed, for the fastest saves. Unchanged objects of
  a loaded file keep their text byte for byte.
- **Errors** have a readable message and the engine's error name in
  `error.code` (for example `InvalidPdfHeader`). Where pdf-lib throws one of its
  error classes (`EncryptedPDFError`, `MissingDAEntryError`, …), bm-pdf throws
  that class, as a real subclass (`instanceof` works).
- **Damaged files** are repaired without `console.warn` output. bm-pdf opens
  more damaged files than pdf-lib: in a mutation test over pdf-lib's test
  files, 227 of 1,500 opened only in bm-pdf and 9 only in pdf-lib.
- **Low-level objects.** `context.obj`, `register`, `lookup`, `assign` and
  `delete` work on every object, the ones the engine manages included: edits
  to a page, the catalog or the page tree (its `Kids`, `pushLeafNode`) reach
  the engine's model; an edited font, image or embedded page is written as
  edited from then on. Differences: objects the engine generates (content it
  drew, the page tree of a new document) read with numbers from 2^30 on and are
  renumbered when edited or saved; one generation of an object number is live
  at a time; the catalog and the page tree cannot be deleted. `context.trailerInfo` is
  read-only on loaded documents.

The [documentation](https://hunghg255.github.io/bm-pdf/docs.html#migrating) lists
every difference, and the [status table](https://hunghg255.github.io/bm-pdf/docs.html#limits)
what is still being worked on.

## Reliability

Every CI run builds the engine on Linux, macOS and Windows (x64 and arm64), runs
bm-pdf's own tests (340+) on the native and WebAssembly engines, pdf-lib's test
suite, a browser test in Chromium, and installs the packed package on each
platform. The tests include:

- **Output checks against pdf-lib**: drawing operators, font metrics and
  encodings for the 14 standard fonts and 49 TrueType/OpenType fonts (extracted
  text and rendered pixels compared with poppler), images, forms, page copying.
- **Damaged input**: hand-made broken files and 600 seeded mutations of
  pdf-lib's test files (byte flips, truncation, injected tokens) must either
  load and save a readable file or throw an `Error` with a `code`; never crash.
  Longer local runs (23,000 mutations) found no crash or hang.
- **Memory**: repeated load/edit/save, custom fonts, images, page copying and
  form filling in one process keep the JS heap and native memory flat
  (`node --expose-gc bench/soak.cjs` runs the long version).

## Develop

Requires Zig 0.17 and Node.js 18.17+.

```sh
npm run fetch:references   # pinned napi-zig (build) and pdf-lib (tests, assets) into reference/
npm ci
npm run build              # native addon (zig-out/)
npm run build:wasm         # WebAssembly build (dist/bm-pdf.wasm)
npm run build:browser      # browser bundle (dist/bm-pdf.browser.mjs)
npm test                   # Zig unit tests + Node tests on the native addon
npm run test:wasm          # Node tests on WebAssembly
npm run test:upstream      # pdf-lib's own test suite
npm run test:browser       # Playwright, Chromium
npm run test:apps          # pdf-lib's apps/node integration scripts, rendered and compared
npm run build:site && npm run test:site   # docs site and playground (site-out/)
```

`docs/ARCHITECTURE.md` describes the repository layout and how the layers fit
together; `docs/IMPLEMENTATION_NOTES.md` describes how the engine works and was
validated; `docs/API_INVENTORY.md` (`npm run api:inventory`) compares the
exported API with pdf-lib's.

### Releases

Pushing a tag `v<version>` that matches `package.json` runs CI and publishes the
tested package to npm (`NPM_TOKEN` secret). The documentation site is deployed
to GitHub Pages from `main` (`.github/workflows/pages.yml`).

## Acknowledgements

bm-pdf implements the API of [pdf-lib](https://github.com/Hopding/pdf-lib) by
Andrew Dillon (MIT) and ships its TypeScript declarations; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

MIT. Third-party code and data are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
