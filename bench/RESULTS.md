# Benchmark results

Run on 2026-12-06 (updated), Node v22.23.5, 4 vCPU Linux container (shared and noisy: the same scenario varies by up to ±30% between runs); median of 15 runs after one warm-up.
pdf-lib 1.17.1 with default save options (object streams + compressed content). bm-pdf with defaults: a loaded file keeps its unmodified objects byte for byte (and its object streams, behind an uncompressed cross-reference stream); new page content is written uncompressed.

Reproduce: `npm run build && npm run build:wasm && npm run build:browser`, then `node bench/compare.cjs 15` and `node bench/run-browser.cjs` (assets from `reference/pdf-lib/assets`, or set `BENCH_ASSETS`). The engine alone, without JS: `zig build bench -Doptimize=ReleaseSafe`, then `zig-out/bin/bench-load-save <file.pdf>`, `--text`, `--shapes`, `--png <file.png>`, `--copy <file.pdf>` or `--flatten <file.pdf>`.

Every scenario runs repeatedly in one process, so caches that a real application would also hit are warm after the first run:

- **custom font** and **images**: embedding the same font file or PNG again reuses the work done the first time (fonts by content hash, shared fontkit shaping/subset caches; the last few PNGs by full content comparison, decoded and compressed planes). The first embedding of a font or PNG costs what it always did (fontkit and deflate): about 25 ms for the TTF and 20 ms for the PNG here.
- **copyPages**: the source document's parsed copy is reused by later `copyPages` calls while the source is unchanged (the scenario copies three times per run).
- **load/save of large files**: freed large buffers are kept for the next load or save (up to 8 buffers, 256 MiB), so repeated large loads do not pay fresh page faults.

## Node.js

Four runs of `node bench/compare.cjs 15` back to back on the same build (the latest commit on this branch). In three of them every scenario was above 30x; the lowest speedups were 30.6x (normal.pdf), 30.8x (flatten), 33.7x (copyPages) and 34.1x (text). In the fourth, while the machine was busy, three short scenarios dropped below 30x: shapes 29.3x, fancy_fields 29.4x and flatten 24.9x. The third and fourth runs are shown in full.

Later builds (helper thread off by default, page content in a per-document arena) were run four more times back to back, alternating `BM_PDF_PREFAULT=1` and `=0`. The same build gave copyPages 21.7x and 32.3x, fancy_fields 21.7x and 31.4x, and flatten 17.9x and 35.0x in two of those runs, with pdf-lib's own times changing far less than bm-pdf's. On this machine the sub-millisecond scenarios swing by up to 2x between runs, so a single run cannot show whether they are above 30x.

Run 3 (quiet):

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm | native speedup | wasm speedup | size pdf-lib / bm-pdf |
|---|---|---|---|---|---|---|
| create: 100 pages of text | 79.8 ms | 1.6 ms | 5.4 ms | 51.4x | 14.8x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 326 ms | 8.1 ms | 20.2 ms | 40.3x | 16.1x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 138 ms | 0.5 ms | 4.6 ms | 277.9x | 29.9x | 585 KB / 623 KB |
| custom font: TTF subset, 20 pages | 292 ms | 1.8 ms | 13.8 ms | 163.1x | 21.2x | 15 KB / 113 KB |
| load + save: normal.pdf (78 KB) | 7.6 ms | 0.1 ms | 2.6 ms | 102.3x | 2.9x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 1350 ms | 23.6 ms | 51.7 ms | 57.2x | 26.1x | 21913 KB / 22485 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 600 ms | 11.7 ms | 28.9 ms | 51.1x | 20.7x | 7259 KB / 8557 KB |
| copyPages: us_constitution x 3 into a new doc | 33.5 ms | 0.7 ms | 3.3 ms | 50.2x | 10.1x | 1082 KB / 1128 KB |
| forms: fill every text field (fancy_fields) | 30.1 ms | 0.7 ms | 3.3 ms | 42.8x | 9.2x | 89 KB / 122 KB |
| forms: load + save 726-field combed form | 66.5 ms | 0.6 ms | 2.2 ms | 103.7x | 29.7x | 207 KB / 568 KB |
| forms: flatten (form_to_flatten) | 8.7 ms | 0.2 ms | 0.7 ms | 36.6x | 12.3x | 31 KB / 37 KB |
| module load | 52.9 ms | 8.6 ms | 28.3 ms |  |  |  |
| peak RSS | 541 MB | 563 MB | 687 MB |  |  |  |

Run 4 (busy):

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm | native speedup | wasm speedup | size pdf-lib / bm-pdf |
|---|---|---|---|---|---|---|
| create: 100 pages of text | 66.2 ms | 1.8 ms | 5.0 ms | 35.9x | 13.2x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 351 ms | 12.0 ms | 15.3 ms | 29.3x | 22.9x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 98.9 ms | 0.6 ms | 2.4 ms | 152.8x | 40.5x | 585 KB / 623 KB |
| custom font: TTF subset, 20 pages | 274 ms | 2.9 ms | 9.9 ms | 93.2x | 27.8x | 15 KB / 113 KB |
| load + save: normal.pdf (78 KB) | 7.6 ms | 0.2 ms | 1.6 ms | 45.6x | 4.7x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 1254 ms | 21.0 ms | 47.6 ms | 59.6x | 26.3x | 21913 KB / 22485 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 645 ms | 11.7 ms | 26.7 ms | 55.1x | 24.2x | 7259 KB / 8557 KB |
| copyPages: us_constitution x 3 into a new doc | 26.9 ms | 0.9 ms | 3.5 ms | 30.7x | 7.8x | 1082 KB / 1128 KB |
| forms: fill every text field (fancy_fields) | 29.8 ms | 1.0 ms | 3.4 ms | 29.4x | 8.7x | 89 KB / 122 KB |
| forms: load + save 726-field combed form | 64.7 ms | 0.9 ms | 2.0 ms | 75.4x | 33.1x | 207 KB / 568 KB |
| forms: flatten (form_to_flatten) | 10.7 ms | 0.4 ms | 0.7 ms | 24.9x | 15.7x | 31 KB / 37 KB |
| module load | 48.7 ms | 14.1 ms | 24.2 ms |  |  |  |
| peak RSS | 536 MB | 569 MB | 684 MB |  |  |  |

## Browser

From an earlier build (before the changes listed under "Recent changes"); Chromium 158.0.8127.88
| Scenario | pdf-lib | bm-pdf (wasm) | speedup |
|---|---|---|---|
| create: 100 pages of text | 73.3 ms | 7.5 ms | 9.8x |
| create: 50 pages x 300 shapes | 282 ms | 17.5 ms | 16.1x |
| images: JPG + PNG(alpha) on 20 pages | 98.2 ms | 6.1 ms | 16.1x |
| custom font: TTF subset, 20 pages | 148 ms | 8.0 ms | 18.6x |
| load + save: normal.pdf (78 KB) | 8.2 ms | 0.7 ms | 11.7x |
| load + edit + save: bixby_guide.pdf (24 MB) | 2565 ms | 77.5 ms | 33.1x |
| load + save: with_large_page_count.pdf (8.5 MB) | 990 ms | 44.9 ms | 22.0x |
| copyPages: us_constitution x 3 into a new doc | 38.9 ms | 7.1 ms | 5.5x |
| forms: fill every text field (fancy_fields) | 64.8 ms | 2.4 ms | 27.0x |
| forms: load + save 726-field combed form | 95.2 ms | 6.4 ms | 14.9x |
| forms: flatten (form_to_flatten) | 19.5 ms | 0.9 ms | 21.7x |
| library load (incl. wasm compile) | 24.9 ms | 80.4 ms | |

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
