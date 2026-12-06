# Benchmark results

Run on 2026-12-06 (updated), Node v22.23.5, 4 vCPU Linux container (shared and noisy: the same scenario varies by up to ±30% between runs); median of 15 runs after one warm-up.
pdf-lib 1.17.1 with default save options (object streams + compressed content). bm-pdf with defaults: a loaded file keeps its unmodified objects byte for byte (and its object streams, behind an uncompressed cross-reference stream); new page content is written uncompressed.

Reproduce: `npm run build && npm run build:wasm && npm run build:browser`, then `node bench/compare.cjs 15` and `node bench/run-browser.cjs` (assets from `reference/pdf-lib/assets`, or set `BENCH_ASSETS`). The engine alone, without JS: `zig build bench -Doptimize=ReleaseSafe`, then `zig-out/bin/bench-load-save <file.pdf>`, `--text`, `--shapes`, `--png <file.png>`, `--copy <file.pdf>` or `--flatten <file.pdf>`.

Every scenario runs repeatedly in one process, so caches that a real application would also hit are warm after the first run:

- **custom font** and **images**: embedding the same font file or PNG again reuses the work done the first time (fonts by content hash, shared fontkit shaping/subset caches; the last few PNGs by full content comparison, decoded and compressed planes). The first embedding of a font or PNG costs what it always did (fontkit and deflate): about 25 ms for the TTF and 20 ms for the PNG here.
- **copyPages**: the source document's parsed copy is reused by later `copyPages` calls while the source is unchanged (the scenario copies three times per run).
- **load/save of large files**: freed large buffers are kept for the next load or save (up to 8 buffers, 256 MiB), so repeated large loads do not pay fresh page faults.

## Node.js

Two runs of `node bench/compare.cjs 15`, back to back on the same build, to show the noise: the first ran while the machine was busy (every engine slower, and the shortest scenarios hit hardest), the second while it was quiet.

Run 1:

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm | native speedup | wasm speedup | size pdf-lib / bm-pdf |
|---|---|---|---|---|---|---|
| create: 100 pages of text | 52.8 ms | 1.9 ms | 5.3 ms | 27.3x | 9.9x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 369 ms | 12.4 ms | 25.3 ms | 29.7x | 14.6x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 122 ms | 0.6 ms | 3.4 ms | 188.4x | 35.8x | 585 KB / 623 KB |
| custom font: TTF subset, 20 pages | 219 ms | 2.7 ms | 8.0 ms | 80.3x | 27.2x | 15 KB / 113 KB |
| load + save: normal.pdf (78 KB) | 6.0 ms | 0.2 ms | 2.0 ms | 26.1x | 3.0x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 1311 ms | 29.9 ms | 45.5 ms | 43.8x | 28.8x | 21913 KB / 22485 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 673 ms | 18.0 ms | 26.5 ms | 37.3x | 25.4x | 7259 KB / 8557 KB |
| copyPages: us_constitution x 3 into a new doc | 35.5 ms | 1.1 ms | 3.1 ms | 33.2x | 11.5x | 1082 KB / 1128 KB |
| forms: fill every text field (fancy_fields) | 26.8 ms | 1.2 ms | 2.8 ms | 22.5x | 9.5x | 89 KB / 122 KB |
| forms: load + save 726-field combed form | 64.9 ms | 1.0 ms | 2.0 ms | 67.7x | 32.2x | 207 KB / 568 KB |
| forms: flatten (form_to_flatten) | 10.3 ms | 0.4 ms | 0.7 ms | 25.9x | 13.9x | 31 KB / 37 KB |
| module load | 49.4 ms | 10.9 ms | 36.2 ms |  |  |  |
| peak RSS | 527 MB | 567 MB | 695 MB |  |  |  |

Run 2:

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm | native speedup | wasm speedup | size pdf-lib / bm-pdf |
|---|---|---|---|---|---|---|
| create: 100 pages of text | 73.4 ms | 1.3 ms | 7.7 ms | 54.8x | 9.5x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 295 ms | 7.0 ms | 14.0 ms | 42.1x | 21.1x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 96.8 ms | 0.3 ms | 2.5 ms | 281.4x | 38.9x | 585 KB / 623 KB |
| custom font: TTF subset, 20 pages | 184 ms | 1.8 ms | 7.2 ms | 104.2x | 25.4x | 15 KB / 113 KB |
| load + save: normal.pdf (78 KB) | 4.9 ms | 0.1 ms | 2.0 ms | 47.6x | 2.5x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 1337 ms | 21.8 ms | 48.3 ms | 61.2x | 27.7x | 21913 KB / 22485 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 642 ms | 12.2 ms | 32.9 ms | 52.6x | 19.5x | 7259 KB / 8557 KB |
| copyPages: us_constitution x 3 into a new doc | 23.5 ms | 0.7 ms | 3.9 ms | 34.3x | 6.0x | 1082 KB / 1128 KB |
| forms: fill every text field (fancy_fields) | 30.5 ms | 0.7 ms | 4.0 ms | 46.6x | 7.6x | 89 KB / 122 KB |
| forms: load + save 726-field combed form | 68.7 ms | 1.0 ms | 3.4 ms | 67.0x | 20.0x | 207 KB / 568 KB |
| forms: flatten (form_to_flatten) | 10.1 ms | 0.3 ms | 0.6 ms | 31.5x | 17.5x | 31 KB / 37 KB |
| module load | 71.3 ms | 10.3 ms | 33.9 ms |  |  |  |
| peak RSS | 528 MB | 575 MB | 669 MB |  |  |  |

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
- Object streams and cross-reference streams are inflated on a helper thread (src/prefetch.zig) while the caller goes on; a container the helper has not started is inflated by its reader as before. `BM_PDF_PREFETCH=0` turns it off; test/prefetch.test.cjs checks the saved bytes match.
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
