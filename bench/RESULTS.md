# Benchmark results

Run on 2026-12-07 (full rerun after the PDFObjectCopier and WebAssembly memory changes), Node v22.23.5, 4 vCPU Linux container (shared and noisy: the same scenario varies by up to ±30% between runs); median of 15 runs after one warm-up.
pdf-lib 1.17.1 with default save options (object streams + compressed content). bm-pdf with defaults: a loaded file keeps its unmodified objects byte for byte (and its object streams, behind an uncompressed cross-reference stream); new page content is written uncompressed.

Reproduce: `npm run build && npm run build:wasm && npm run build:browser`, then `node bench/compare.cjs 15`, `node bench/run-browser.cjs` and `node bench/lowlevel.cjs 10` (assets from `reference/pdf-lib/assets`, or set `BENCH_ASSETS`). The engine alone, without JS: `zig build bench -Doptimize=ReleaseSafe`, then `zig-out/bin/bench-load-save <file.pdf>`, `--text`, `--shapes`, `--png <file.png>`, `--copy <file.pdf>` or `--flatten <file.pdf>`.

Every scenario runs repeatedly in one process, so caches that a real application would also hit are warm after the first run:

- **custom font** and **images**: embedding the same font file or PNG again reuses the work done the first time (fonts by content hash, shared fontkit shaping/subset caches; the last few PNGs by full content comparison, decoded and compressed planes). The first embedding of a font or PNG costs what it always did (fontkit and deflate): about 25 ms for the TTF and 20 ms for the PNG here.
- **copyPages**: the source document's parsed copy is reused by later `copyPages` calls while the source is unchanged (the scenario copies three times per run).
- **load/save of large files**: freed large buffers are kept for the next load or save (up to 8 buffers, 256 MiB), so repeated large loads do not pay fresh page faults.

## 2026-12-07: low-level PDFObjectCopier

Between two documents, `PDFObjectCopier` now copies each reference (with everything it references) in the engine: the same objects the JS context would return, numbered in the same order (the saved output is byte for byte the JS copier's on every pdf-lib test PDF), without building every source object in JS. Pending JS edits to objects the copy reaches are written first, as `lookup()` would see them; an object is checked only when the copy reaches it. Copied stream data shares the source file's bytes.

Copy 100 pages of with_large_page_count.pdf (8.5 MB, 756 pages) with `copier.copy(page.node)`, median of 12 runs:

| | pdf-lib | bm-pdf before | bm-pdf native | bm-pdf wasm |
|---|---|---|---|---|
| load | 337 ms | 6.6 ms | 6.8 ms | 11.7 ms |
| copy 100 pages | 35–40 ms | 398 ms | **10–13 ms** | 15–18 ms |
| save | 209 ms | 41 ms | **6 ms** | 9 ms |
| peak RSS, 12 rounds without explicit GC | 252 MB | 532 MB | 326 MB | 211 MB |

Every page (756), copy only, median of 5 interleaved rounds: pdf-lib 59 ms, bm-pdf native 30–36 ms, wasm 37–39 ms (wasm was 81–85 ms before the changes listed below, 55 ms before the page and memory-growth changes and 45 ms before the reference-map and number changes). With load and save (`node bench/compare.cjs`): pdf-lib 579–583 ms, native 57–72 ms, wasm 81–89 ms (measured before the last changes).

Other changes behind these numbers:

- `copier.copy(page)` for a page read from the source and not edited since is one engine call: the engine copies everything the page's entries reach (inherited ones added, /Parent left out) and returns (number, generation, copy's number) for the references in those entries; the JS copier then builds the page as before, finding every reference's copy without asking the engine. (A first version returned the copied entries packed, to be decoded in JS: decoding names and numbers cost more than cloning.)
- `PDFNumber` text for numbers from 1e-6 up to 1e21 is JavaScript's own, as in pdf-lib, without an engine call (in WebAssembly each call also created a string). Below 1e-6 the engine still writes the exact decimal.
- `PDFName.of` skips the #xx unescaping regex for names without `#`, and snapshots of lent objects walk their maps without allocating an entry per key.
- The WebAssembly build's allocator grows linear memory in steps of at least an eighth of its size (4 MB at least) instead of by each allocation's size. Each grow cost 1–20 ms in V8 (detached views, collections brought forward by external memory pressure); a copy of every page grew memory several times. With the steps, copies after the first rarely grow it, and the median copy of every page went from 55 to 45 ms.
- Objects JS reads from the engine are packed straight from the parsed object (no intermediate copy); in WASM the packed bytes are written to a reused scratch area in linear memory instead of a new buffer per object.
- Checking whether an object is managed by JS uses an index built once per copier session instead of a scan per object.
- Objects the copy reads unchanged from the source file share its names, strings, arrays and dictionaries instead of duplicating them.
- Copying page and dictionary maps iterates them in place instead of building an entries array.
- `getPage(i)` no longer lists every page on each call (it was quadratic in a loop over pages).
- `copyPDFPage` walks up the page tree only for inherited entries the page lacks (pages read from the engine carry all four).
- Lent objects are read from the engine in one call, as one packed buffer, and integers are formatted without calling into the engine.
- The engine tells V8 roughly how much native memory a document holds (twice the input when loaded, four times the source per copier session), so dropped documents are collected sooner: a loop of 12 full copies peaked at 772 MB before that and about 300–580 MB after (pdf-lib: 279 MB; 260 MB with `gc()` after each round).

One difference from the JS copier remains: a source stream with an indirect /Length edited in place in JS before the copy is copied with a direct /Length, without also copying the (now unused) length object.

## 2026-12-07: own low-level code (no compiled pdf-lib modules)

Same machine type, but busier: pdf-lib itself ran 1.5–2x slower than in the 2026-12-06 runs below, so compare speedups rather than milliseconds. `node bench/compare.cjs 15`:

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm | native speedup | wasm speedup | size pdf-lib / bm-pdf |
|---|---|---|---|---|---|---|
| create: 100 pages of text | 156 ms | 2.3 ms | 12.1 ms | 68.0x | 12.9x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 600 ms | 13.0 ms | 28.5 ms | 46.0x | 21.1x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 173 ms | 0.6 ms | 4.9 ms | 283.0x | 35.3x | 585 KB / 623 KB |
| custom font: TTF subset, 20 pages | 369 ms | 3.9 ms | 21.8 ms | 95.2x | 17.0x | 15 KB / 113 KB |
| load + save: normal.pdf (78 KB) | 10.0 ms | 0.2 ms | 3.7 ms | 48.2x | 2.7x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 2092 ms | 30.5 ms | 93.2 ms | 68.7x | 22.5x | 21913 KB / 22485 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 1107 ms | 18.5 ms | 39.6 ms | 59.7x | 28.0x | 7259 KB / 8557 KB |
| copyPages: us_constitution x 3 into a new doc | 53.6 ms | 1.3 ms | 5.3 ms | 41.6x | 10.0x | 1082 KB / 1128 KB |
| forms: fill every text field (fancy_fields) | 35.3 ms | 1.6 ms | 3.4 ms | 22.3x | 10.4x | 89 KB / 122 KB |
| forms: load + save 726-field combed form | 78.9 ms | 1.0 ms | 3.1 ms | 76.2x | 25.3x | 207 KB / 568 KB |
| forms: flatten (form_to_flatten) | 12.4 ms | 0.5 ms | 1.0 ms | 23.2x | 11.9x | 31 KB / 37 KB |
| module load | 101 ms | 20.0 ms | 43.9 ms |  |  |  |
| peak RSS | 507 MB | 545 MB | 612 MB |  |  |  |

`node bench/run-browser.cjs` (Chromium 158). The browser build is now one module, 106 KB gzipped JavaScript + 291 KB WebAssembly (pdf-lib: 202 KB):

| Scenario | pdf-lib | bm-pdf (wasm) | speedup |
|---|---|---|---|
| create: 100 pages of text | 128 ms | 12.7 ms | 10.1x |
| create: 50 pages x 300 shapes | 522 ms | 72.4 ms | 7.2x |
| images: JPG + PNG(alpha) on 20 pages | 155 ms | 6.7 ms | 23.1x |
| custom font: TTF subset, 20 pages | 292 ms | 17.3 ms | 16.8x |
| load + save: normal.pdf (78 KB) | 12.9 ms | 1.2 ms | 10.7x |
| load + edit + save: bixby_guide.pdf (24 MB) | 3233 ms | 189 ms | 17.1x |
| load + save: with_large_page_count.pdf (8.5 MB) | 1383 ms | 69.2 ms | 20.0x |
| copyPages: us_constitution x 3 into a new doc | 53.7 ms | 9.6 ms | 5.6x |
| forms: fill every text field (fancy_fields) | 65.2 ms | 4.3 ms | 15.2x |
| forms: load + save 726-field combed form | 134 ms | 8.9 ms | 15.1x |
| forms: flatten (form_to_flatten) | 23.0 ms | 1.4 ms | 16.4x |
| library load (incl. wasm compile) | 43.9 ms | 85.7 ms | |

The low-level API, now bm-pdf's own code (`lowlevel/`), against pdf-lib's same classes: `node bench/lowlevel.cjs 10` (median of 10, one process per engine), rerun 2026-12-07 (pdf-lib's own times were about half those of the first run, so the machine was quieter). The copier row was 758 ms (pdf-lib), 892 ms (native) and 1702 ms (wasm) in the first run of this section, before the engine copied references:

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm |
|---|---|---|---|
| PDFParser: parse normal.pdf (78 KB) | 3.2 ms | 3.3 ms | 3.9 ms |
| PDFParser: parse with_large_page_count (8.5 MB) | 223 ms | 172 ms | 223 ms |
| context.flateStream: deflate 1.4 MB content | 11.0 ms | 5.1 ms | 9.7 ms |
| PngEmbedder.for + embed | 88.4 ms | 54.6 ms | 67.6 ms |
| JpegEmbedder.for + embed | 0.01 ms | 0.01 ms | 0.02 ms |
| svgPathToOperators (1000 commands) | not exported | 1.8 ms | 2.0 ms |
| PDFObjectCopier: load + copy 100 pages | 380 ms | 13.9 ms | 36.3 ms |
| peak RSS | 187 MB | 339 MB | 341 MB |

Fixed while measuring: a lookup of an object the context had already lent out read it back from the engine every time, and each `getPage(i)` re-serialized every lent object, so copying 100 loaded pages with `PDFObjectCopier` took 11.7 s (pdf-lib: 0.76 s); it now takes about 0.9 s. `PDFParser`'s fallback search for `endstream` went from 820 ms to about 430 ms on the 8.5 MB file. Memory: after 40 rounds of that copy scenario RSS stays at about 624 MB from round 10 on (the engine's retained buffers, not a leak); `node --expose-gc bench/soak.cjs 500` levels off at about 158 MB RSS, 10 MB heap.

## Node.js

Two runs of `node bench/compare.cjs 15` back to back on the latest build (2026-12-07). Every scenario except the new `PDFObjectCopier` one is above 25x on native; the shortest ones (normal.pdf, fill every field, flatten: 0.1–0.9 ms) move between 26x and 42x from run to run. `PDFObjectCopier: every page` (load, copy all 756 pages with `copier.copy(page.node)`, save) is 8–10x native and 6.5–7x WebAssembly: loading and saving are as fast as in the other scenarios, the copy itself (32–45 ms) is about level with pdf-lib's copy (52 ms), because pdf-lib has already parsed every object at load while bm-pdf parses them during the copy.

Peak RSS is higher than in earlier runs (about 760 MB, was about 550 MB) because the process now also runs the PDFObjectCopier scenario 16 times; `node --expose-gc bench/soak.cjs 500` still levels off at about 157 MB RSS, 10 MB heap.

Run 1:

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm | native speedup | wasm speedup | size pdf-lib / bm-pdf |
|---|---|---|---|---|---|---|
| create: 100 pages of text | 53.3 ms | 1.1 ms | 4.7 ms | 47.1x | 11.4x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 285 ms | 6.0 ms | 12.8 ms | 47.8x | 22.2x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 98.6 ms | 0.5 ms | 1.4 ms | 197.4x | 69.3x | 585 KB / 623 KB |
| custom font: TTF subset, 20 pages | 151 ms | 1.8 ms | 10.4 ms | 85.3x | 14.6x | 15 KB / 113 KB |
| load + save: normal.pdf (78 KB) | 4.8 ms | 0.1 ms | 0.3 ms | 42.3x | 14.4x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 1119 ms | 20.3 ms | 46.1 ms | 55.1x | 24.3x | 21913 KB / 22485 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 549 ms | 11.5 ms | 23.3 ms | 47.6x | 23.6x | 7259 KB / 8557 KB |
| copyPages: us_constitution x 3 into a new doc | 22.5 ms | 0.8 ms | 1.6 ms | 29.5x | 13.9x | 1082 KB / 1128 KB |
| PDFObjectCopier: every page of with_large_page_count.pdf | 583 ms | 56.6 ms | 81.4 ms | 10.3x | 7.2x | 7206 KB / 8264 KB |
| forms: fill every text field (fancy_fields) | 22.6 ms | 0.8 ms | 1.4 ms | 29.6x | 16.5x | 89 KB / 122 KB |
| forms: load + save 726-field combed form | 47.8 ms | 0.7 ms | 1.3 ms | 73.1x | 35.8x | 207 KB / 568 KB |
| forms: flatten (form_to_flatten) | 8.0 ms | 0.3 ms | 0.6 ms | 29.9x | 14.4x | 31 KB / 37 KB |
| module load | 88.7 ms | 12.4 ms | 32.2 ms |  |  |  |
| peak RSS | 536 MB | 767 MB | 738 MB |  |  |  |

Run 2:

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm | native speedup | wasm speedup | size pdf-lib / bm-pdf |
|---|---|---|---|---|---|---|
| create: 100 pages of text | 49.6 ms | 1.1 ms | 4.8 ms | 45.6x | 10.4x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 280 ms | 6.0 ms | 12.5 ms | 46.4x | 22.3x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 90.4 ms | 0.5 ms | 1.4 ms | 200.1x | 65.5x | 585 KB / 623 KB |
| custom font: TTF subset, 20 pages | 142 ms | 2.9 ms | 10.2 ms | 49.5x | 13.9x | 15 KB / 113 KB |
| load + save: normal.pdf (78 KB) | 4.7 ms | 0.2 ms | 0.4 ms | 27.3x | 12.4x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 1076 ms | 22.0 ms | 45.5 ms | 48.8x | 23.6x | 21913 KB / 22485 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 519 ms | 11.8 ms | 28.7 ms | 44.2x | 18.1x | 7259 KB / 8557 KB |
| copyPages: us_constitution x 3 into a new doc | 25.3 ms | 0.8 ms | 1.7 ms | 30.1x | 14.5x | 1082 KB / 1128 KB |
| PDFObjectCopier: every page of with_large_page_count.pdf | 579 ms | 72.1 ms | 89.4 ms | 8.0x | 6.5x | 7206 KB / 8264 KB |
| forms: fill every text field (fancy_fields) | 22.8 ms | 0.9 ms | 1.3 ms | 26.5x | 17.9x | 89 KB / 122 KB |
| forms: load + save 726-field combed form | 48.1 ms | 0.7 ms | 1.4 ms | 64.2x | 34.7x | 207 KB / 568 KB |
| forms: flatten (form_to_flatten) | 8.2 ms | 0.3 ms | 0.6 ms | 28.4x | 13.4x | 31 KB / 37 KB |
| module load | 46.6 ms | 12.7 ms | 26.4 ms |  |  |  |
| peak RSS | 527 MB | 758 MB | 744 MB |  |  |  |

## Browser

`node bench/run-browser.cjs`, Chromium 158.0.8127.88. The browser build is one module: 108 KB of JavaScript and 292 KB of WebAssembly gzipped (400 KB; pdf-lib: 202 KB). The WebAssembly module is built with ReleaseSmall and now has its own allocator, which grows linear memory in large steps (see the PDFObjectCopier section above). Library load (fetching and compiling the engine) varies between 30 and 50 ms here (pdf-lib: about 22 ms).

| Scenario | pdf-lib | bm-pdf (wasm) | speedup |
|---|---|---|---|
| create: 100 pages of text | 66.0 ms | 6.2 ms | 10.6x |
| create: 50 pages x 300 shapes | 276 ms | 22.5 ms | 12.3x |
| images: JPG + PNG(alpha) on 20 pages | 104 ms | 1.9 ms | 54.5x |
| custom font: TTF subset, 20 pages | 166 ms | 7.2 ms | 23.0x |
| load + save: normal.pdf (78 KB) | 9.0 ms | 0.5 ms | 18.0x |
| load + edit + save: bixby_guide.pdf (24 MB) | 2475 ms | 78.0 ms | 31.7x |
| load + save: with_large_page_count.pdf (8.5 MB) | 936 ms | 37.3 ms | 25.1x |
| copyPages: us_constitution x 3 into a new doc | 37.0 ms | 6.2 ms | 6.0x |
| PDFObjectCopier: every page of with_large_page_count.pdf | 1008 ms | 95.8 ms | 10.5x |
| forms: fill every text field (fancy_fields) | 51.9 ms | 1.8 ms | 28.8x |
| forms: load + save 726-field combed form | 89.0 ms | 6.3 ms | 14.1x |
| forms: flatten (form_to_flatten) | 16.7 ms | 0.6 ms | 27.8x |
| library load (incl. wasm compile) | 21.8 ms | 50.0 ms | |

## Recent changes

- Copied pages are written from their source text (with renumbered references) until they change, instead of re-serializing the parsed copy. Page templates are recorded while pages are loaded.
- Arenas are a single-threaded bump allocator (src/arena.zig). Zig's std arena is thread-safe and paid atomic operations on every allocation.
- Large saved outputs (512 KiB and up) are copied with non-temporal stores, which skip reading the destination into the cache.
- Plain integers are read in one pass. Copy maps are presized. copyPages returns typed arrays.
- drawText with a standard font passes its options as packed numbers, as shapes do. Reading an options object cost one Node-API property lookup per field.
- Text field appearances for ASCII text in a standard font are laid out natively (src/text_layout.zig, a step-for-step port of text-layout.js; test/native-text-layout.test.cjs checks the saved bytes match). Other text and fonts use the JavaScript layout.
- Blocks freed by the warm pool are unmapped on its own thread. On the main thread, munmap after a garbage-collection burst cost about 300 µs of kernel time per form-fill run (TLB shootdowns).
- Object tables are sized from the cross-reference stream's /Size instead of doubling.
- Object streams and cross-reference streams can be inflated on a helper thread (src/prefetch.zig) while the caller goes on; a container the helper has not started is inflated by its reader as before. It is off by default and turned on with `BM_PDF_PREFETCH=1`: in back-to-back benchmark runs on this machine, waking the helper and handing results across cores cost more than it saved (load + save of the 8.5 MB file 18–19 ms with it, 16 ms without; copyPages, fancy_fields and flatten also slower with it). test/prefetch.test.cjs checks the saved bytes match with and without it.
- The helper threads waited on their futexes with an uninitialized timeout argument (`futex_3arg`): the wait failed with EFAULT and the threads spun. Fixed.
- ASCII words are measured with one table lookup per character (advance including kerning), and printable ASCII is hex-encoded 16 bytes at a time.

## Where the time goes, and the limits

- **Below or near 30x (native)**: none in quiet runs. In busy runs the shortest scenarios (fill every field, flatten, normal.pdf, 100 pages of text: 0.1-2 ms each) drop to 22-30x, because a fixed delay of a few tenths of a millisecond is a large share of their time. Native instruction counts (callgrind, per run) are steadier:

  | Scenario | Native instructions |
  |---|---|
  | copyPages | about 3.6M |
  | fill every field | about 4.7M (about 1M of it inflating, now mostly on the helper thread) |
  | flatten | about 1.8M |
  | 100 pages of text | about 8.2M |

  This machine retires roughly 1-3.5 instructions per nanosecond on this code.
- **Fill every field** spends about a quarter of its native work inflating: 14 object streams and 11 cross-reference streams per load, because the file has 11 incremental revisions. Most containers hold objects that a later revision replaced, so save must decode and rewrite them; keeping them would put stale objects back in the output. The inflater is table-driven at about 15 instructions per output byte. Small streams are dominated by building Huffman tables. That inflating now runs mostly on the helper thread. Parsing objects (about 13%), field listing, appearance layout (native for ASCII text in standard fonts, JavaScript otherwise) and the Node-API conversions of field infos make up most of the rest.
- **Memory**: each run allocates fresh native memory (the copied input, parsed objects, the output). That memory goes back to the allocator only when V8 finalizes the documents. Reporting it to V8 as external memory was tried: V8 then collects more often, and copyPages got slower (1.35-1.6 ms against 0.7-1.05 ms), so it is not done.
- **The build is ReleaseSafe**, with bounds checks, because the parser reads untrusted input. Hot loops whose bounds are checked up front disable runtime safety locally, and allocations that are written in full skip the 0xAA fill.
- **Input bytes are copied on load.** Referencing the caller's ArrayBuffer instead would save the copy, but a detached or transferred buffer would leave dangling pointers.
- **Load/save of large files** parses lazily: load indexes the cross-reference data and checks object headers; save copies unmodified objects verbatim. What is left is mostly moving bytes and walking the cross-reference table.
- **Shapes and standard-font text** cross as packed numbers (shapes in one call per batch); text still converts its string per call.
- **Images**: PNG embedding is dominated by deflating the decoded pixel planes the first time (fastest deflate level, so image data is about 8% larger than at level 6).
- **Custom fonts**: shaping and subsetting are fontkit (JavaScript), as in pdf-lib; repeated text and repeated subsets are cached per font.
