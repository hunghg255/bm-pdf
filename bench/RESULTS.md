# Benchmark results

Run on 2026-12-06 (updated), Node v22.23.5, 4 vCPU Linux container (shared and noisy: the same scenario varies by up to ±30% between runs); median of 15 runs after one warm-up.
pdf-lib 1.17.1 with default save options (object streams + compressed content). bm-pdf with defaults: a loaded file keeps its unmodified objects byte for byte (and its object streams, behind an uncompressed cross-reference stream); new page content is written uncompressed.

Reproduce: `npm run build && npm run build:wasm && npm run build:browser`, then `node bench/compare.cjs 15` and `node bench/run-browser.cjs` (assets from `reference/pdf-lib/assets`, or set `BENCH_ASSETS`). The engine alone, without JS: `zig build bench -Doptimize=ReleaseSafe`, then `zig-out/bin/bench-load-save <file.pdf>`, `--text`, `--shapes`, `--png <file.png>`, `--copy <file.pdf>` or `--flatten <file.pdf>`.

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
| copy 100 pages | 35 ms | 398 ms | **11–16 ms** | 19–22 ms |
| save | 209 ms | 41 ms | **6 ms** | 9 ms |
| peak RSS, 12 rounds without explicit GC | 252 MB | 532 MB | 326 MB | 211 MB |

Every page (756), copy only, median of 5 interleaved rounds: pdf-lib 52–62 ms, bm-pdf native 32–35 ms, wasm 45 ms (wasm was 81–85 ms before the changes listed below, then 55 ms before the page and memory-growth changes; copying 100 pages is 1.6–1.8x faster than pdf-lib). With load and save (`node bench/compare.cjs`, new scenario): pdf-lib 538 ms, native 60 ms, wasm 105 ms.

Other changes behind these numbers:

- `copier.copy(page)` for a page read from the source and not edited since is one engine call: the engine copies the page's entries (inherited ones added, /Parent left out) and everything they reach, and returns the copied entries packed; JS builds only the new page dictionary.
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

The low-level API, now bm-pdf's own code (`lowlevel/`), against pdf-lib's same classes (median of 10, one process per engine):

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm |
|---|---|---|---|
| PDFParser: parse normal.pdf (78 KB) | 6.5 ms | 5.4 ms | 12.1 ms |
| PDFParser: parse with_large_page_count (8.5 MB) | 592 ms | 432 ms | 652 ms |
| context.flateStream: deflate 1.4 MB content | 28.6 ms | 11.5 ms | 14.4 ms |
| PngEmbedder.for + embed | 168 ms | 99.4 ms | 105 ms |
| JpegEmbedder.for + embed | 0.02 ms | 0.02 ms | 0.10 ms |
| svgPathToOperators (1000 commands) | not exported | 3.9 ms | 15.8 ms |
| PDFObjectCopier: copy 100 pages | 758 ms | 892 ms | 1702 ms |

Fixed while measuring: a lookup of an object the context had already lent out read it back from the engine every time, and each `getPage(i)` re-serialized every lent object, so copying 100 loaded pages with `PDFObjectCopier` took 11.7 s (pdf-lib: 0.76 s); it now takes about 0.9 s. `PDFParser`'s fallback search for `endstream` went from 820 ms to about 430 ms on the 8.5 MB file. Memory: after 40 rounds of that copy scenario RSS stays at about 624 MB from round 10 on (the engine's retained buffers, not a leak); `node --expose-gc bench/soak.cjs 500` levels off at about 158 MB RSS, 10 MB heap.

## Node.js

Four runs of `node bench/compare.cjs 15` back to back on the latest build. In three of them every scenario was above 30x (lowest: flatten 32.6x, fancy_fields 32.7x, fancy_fields 35.0x). In the fourth, every bm-pdf time was 1.5–1.8x its time in the other runs while pdf-lib's were not, and shapes (24.0x), copyPages (24.4x), fancy_fields (28.4x) and flatten (25.2x) fell below 30x. The first and fourth runs are shown in full.

Earlier builds spent more CPU on the warm-pool thread (src/warm_pool.zig): it faulted in blocks that were then unmapped, up to 2 ms of CPU per copyPages run on a 4-vCPU machine. The thread now keeps the tail of a split block and up to 32 freed blocks per size, and prepares fewer blocks of a size whose freed blocks overflow; normal.pdf load + save went from 0.35–0.45 ms to 0.08–0.15 ms.

Run 1:

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm | native speedup | wasm speedup | size pdf-lib / bm-pdf |
|---|---|---|---|---|---|---|
| create: 100 pages of text | 59.5 ms | 1.4 ms | 5.3 ms | 43.5x | 11.3x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 323 ms | 6.8 ms | 14.4 ms | 47.7x | 22.4x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 97.2 ms | 0.5 ms | 2.7 ms | 199.7x | 35.5x | 585 KB / 623 KB |
| custom font: TTF subset, 20 pages | 165 ms | 1.6 ms | 7.4 ms | 100.9x | 22.1x | 15 KB / 113 KB |
| load + save: normal.pdf (78 KB) | 5.1 ms | 0.1 ms | 2.0 ms | 53.2x | 2.5x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 1221 ms | 22.3 ms | 52.4 ms | 54.7x | 23.3x | 21913 KB / 22485 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 669 ms | 12.5 ms | 22.5 ms | 53.5x | 29.7x | 7259 KB / 8557 KB |
| copyPages: us_constitution x 3 into a new doc | 30.8 ms | 0.8 ms | 3.1 ms | 37.5x | 10.1x | 1082 KB / 1128 KB |
| forms: fill every text field (fancy_fields) | 29.3 ms | 0.8 ms | 1.4 ms | 35.0x | 21.1x | 89 KB / 122 KB |
| forms: load + save 726-field combed form | 64.2 ms | 0.6 ms | 3.5 ms | 100.0x | 18.5x | 207 KB / 568 KB |
| forms: flatten (form_to_flatten) | 10.3 ms | 0.3 ms | 0.5 ms | 37.5x | 20.2x | 31 KB / 37 KB |
| module load | 86.3 ms | 8.8 ms | 26.8 ms |  |  |  |
| peak RSS | 541 MB | 552 MB | 659 MB |  |  |  |

Run 4 (bm-pdf slowed by the machine):

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm | native speedup | wasm speedup | size pdf-lib / bm-pdf |
|---|---|---|---|---|---|---|
| create: 100 pages of text | 67.8 ms | 1.4 ms | 5.2 ms | 48.1x | 13.0x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 313 ms | 13.1 ms | 17.6 ms | 24.0x | 17.7x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 106 ms | 0.7 ms | 2.4 ms | 152.2x | 44.5x | 585 KB / 623 KB |
| custom font: TTF subset, 20 pages | 174 ms | 3.1 ms | 7.2 ms | 55.5x | 24.1x | 15 KB / 113 KB |
| load + save: normal.pdf (78 KB) | 6.5 ms | 0.2 ms | 2.1 ms | 39.6x | 3.1x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 1287 ms | 30.5 ms | 40.8 ms | 42.3x | 31.5x | 21913 KB / 22485 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 568 ms | 16.8 ms | 28.0 ms | 33.7x | 20.3x | 7259 KB / 8557 KB |
| copyPages: us_constitution x 3 into a new doc | 32.6 ms | 1.3 ms | 3.8 ms | 24.4x | 8.6x | 1082 KB / 1128 KB |
| forms: fill every text field (fancy_fields) | 32.7 ms | 1.2 ms | 1.8 ms | 28.4x | 18.3x | 89 KB / 122 KB |
| forms: load + save 726-field combed form | 72.2 ms | 1.1 ms | 2.0 ms | 63.5x | 35.6x | 207 KB / 568 KB |
| forms: flatten (form_to_flatten) | 10.4 ms | 0.4 ms | 0.8 ms | 25.2x | 13.7x | 31 KB / 37 KB |
| module load | 66.6 ms | 13.2 ms | 23.3 ms |  |  |  |
| peak RSS | 516 MB | 564 MB | 680 MB |  |  |  |

## Browser

`node bench/run-browser.cjs`, Chromium 158.0.8127.88. The WebAssembly module is built with ReleaseSmall (278 KB gzipped instead of 418 KB for ReleaseSafe), the browser build compresses drawn page content by default, as pdf-lib does, and pdf-lib's low-level modules are a separate chunk loaded by `loadLowLevel()` (86 KB of JavaScript gzipped at startup instead of 236 KB). Measured against a ReleaseSafe module on the same machine, the times are within the run-to-run noise; compression adds about 4 ms to the 300-shapes scenario (2.3 MB of content). Library load (fetching and compiling the engine) went from 65–90 ms to about 30 ms, close to pdf-lib's.

| Scenario | pdf-lib | bm-pdf (wasm) | speedup |
|---|---|---|---|
| create: 100 pages of text | 68.6 ms | 5.8 ms | 11.8x |
| create: 50 pages x 300 shapes | 278 ms | 23.0 ms | 12.1x |
| images: JPG + PNG(alpha) on 20 pages | 100 ms | 2.1 ms | 47.6x |
| custom font: TTF subset, 20 pages | 158 ms | 7.8 ms | 20.3x |
| load + save: normal.pdf (78 KB) | 8.5 ms | 0.5 ms | 17.0x |
| load + edit + save: bixby_guide.pdf (24 MB) | 2557 ms | 72.4 ms | 35.3x |
| load + save: with_large_page_count.pdf (8.5 MB) | 1005 ms | 37.8 ms | 26.6x |
| copyPages: us_constitution x 3 into a new doc | 35.7 ms | 6.2 ms | 5.8x |
| forms: fill every text field (fancy_fields) | 58.8 ms | 1.6 ms | 36.8x |
| forms: load + save 726-field combed form | 105 ms | 5.8 ms | 18.1x |
| forms: flatten (form_to_flatten) | 20.3 ms | 0.6 ms | 33.8x |
| library load (incl. wasm compile) | 20.9 ms | 30.9 ms | |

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
