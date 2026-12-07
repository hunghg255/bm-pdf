# Architecture

bm-pdf has two layers:

- **The Zig engine** (`src/`) parses, edits and writes PDFs. It is built as a
  native Node-API addon and as WebAssembly.
- **The JavaScript layer** (`lib/`) gives the engine pdf-lib's API. It holds the
  classes users touch (`PDFDocument`, `PDFPage`, `PDFDict`, the form fields…),
  so that `instanceof`, prototypes and TypeScript types are pdf-lib's own.
  Work is done by the engine.

## Repository layout

```
lib/                      JavaScript, published as is (package "main": lib/index.js)
  index.js                public entry: PDFDocument, PDFPage, PDFFont, PDFImage, colors, exports
  native/
    binding.js            loads the engine: local build, prebuilt addon, or WebAssembly
    errors.js             engine error names → readable messages and pdf-lib error classes
    state.js              per-document native state shared by the API modules
  core/                   pdf-lib's object model
    primitives.js         PDFName, PDFNumber, PDFString, PDFRef, PDFOperator, operator builders
    collections.js        PDFArray, PDFDict
    streams.js            PDFStream, PDFRawStream, PDFFlateStream, PDFContentStream
    structures.js         PDFHeader, PDFTrailer, cross-reference sections
    context.js            PDFContext, bridged to the engine's object graph
    errors.js, enums.js, cache.js
    decode/               stream decoders (Flate, LZW, ASCII85, ASCIIHex, RunLength)
  writer/                 PDFWriter, PDFStreamWriter, object and cross-reference streams
  text/                   line splitting and text layout for form fields
  api/                    forms, custom fonts (through fontkit), viewer preferences
  lowlevel/               pdf-lib's low-level API (parsers, embedders, page tree,
                          AcroForm classes, operator helpers), loaded on first use
browser/                  browser entry pieces (the bundle is built into dist/)
src/                      the Zig engine; src/lib.zig is the Node-API surface
types/                    TypeScript declarations (generated, npm run build:types)
test/                     Node tests (*.test.cjs), fixtures, browser and site tests
  upstream/               runs pdf-lib's own test suite and integration scripts
scripts/                  build, packaging, inventory and reference-fetching scripts
bench/                    benchmarks against pdf-lib
site/                     documentation site and playground sources
docs/                     implementation notes, API inventory, this file
```

Build outputs (not in git): `zig-out/` (native addon), `dist/` (WebAssembly
and browser bundles), `prebuilds/` (addons per platform, built in CI),
`site-out/`, and `reference/`, where `npm run fetch:references` puts the
pinned napi-zig and pdf-lib sources.

## How a call flows

1. `lib/index.js` checks arguments as pdf-lib does and calls the engine through
   `lib/native/binding.js`. On the hot paths (drawing), options are packed
   into a typed array, or into WebAssembly memory, in a single call.
2. The engine (`src/pdf.zig` and the modules it imports) keeps the document
   model. It writes bytes only on `save()`.
3. Engine errors come back as error names. `lib/native/errors.js` turns them
   into readable messages, or into the error class pdf-lib throws.

The low-level object API (`PDFContext`, `lib/core/`) reads objects from the
engine's graph on demand. It writes edits back before the engine next reads
the document (see `docs/IMPLEMENTATION_NOTES.md`).

## Custom fonts

As in pdf-lib, custom fonts need `@pdf-lib/fontkit`, registered with
`registerFontkit`. fontkit parses, shapes and subsets the font, and the engine
writes the font objects. Because it is the same fontkit, glyphs and widths
match pdf-lib's output.
