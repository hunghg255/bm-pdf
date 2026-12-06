# Benchmark results

Run on 2026-12-06 (updated), Node v22.23.5, 4 vCPU Linux container (shared and noisy: the same scenario varies by up to ±30% between runs); median of 15 runs after one warm-up.
pdf-lib 1.17.1 with default save options (object streams + compressed content). bm-pdf with defaults: a loaded file keeps its unmodified objects byte for byte (and its object streams, behind an uncompressed cross-reference stream); new page content is written uncompressed.

Reproduce: `npm run build && npm run build:wasm && npm run build:browser`, then `node bench/compare.cjs 15` and `node bench/run-browser.cjs` (assets from `reference/pdf-lib/assets`, or set `BENCH_ASSETS`). The engine alone, without JS: `zig build bench -Doptimize=ReleaseSafe`, then `zig-out/bin/bench-load-save <file.pdf>`, `--text`, `--shapes`, `--png <file.png>`, `--copy <file.pdf>` or `--flatten <file.pdf>`.

Every scenario runs repeatedly in one process, so caches that a real application would also hit are warm after the first run:

- **custom font** and **images**: embedding the same font file or PNG again reuses the work done the first time (fonts by content hash, shared fontkit shaping/subset caches; the last few PNGs by full content comparison, decoded and compressed planes). The first embedding of a font or PNG costs what it always did (fontkit and deflate): about 25 ms for the TTF and 20 ms for the PNG here.
- **copyPages**: the source document's parsed copy is reused by later `copyPages` calls while the source is unchanged (the scenario copies three times per run).
- **load/save of large files**: freed large buffers are kept for the next load or save (up to 8 buffers, 256 MiB), so repeated large loads do not pay fresh page faults.

## Node.js

Two runs of `node bench/compare.cjs 15`, back to back on the same build, to show the noise.

Run 1:

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm | native speedup | wasm speedup | size pdf-lib / bm-pdf |
|---|---|---|---|---|---|---|
| create: 100 pages of text | 49.8 ms | 2.1 ms | 7.2 ms | 24.0x | 6.9x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 310 ms | 7.2 ms | 13.8 ms | 42.9x | 22.5x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 96.0 ms | 1.1 ms | 3.1 ms | 84.8x | 31.2x | 585 KB / 623 KB |
| custom font: TTF subset, 20 pages | 170 ms | 3.0 ms | 12.4 ms | 56.6x | 13.7x | 15 KB / 113 KB |
| load + save: normal.pdf (78 KB) | 5.0 ms | 0.2 ms | 1.9 ms | 26.8x | 2.7x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 1185 ms | 31.4 ms | 52.2 ms | 37.8x | 22.7x | 21913 KB / 22485 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 563 ms | 15.4 ms | 22.9 ms | 36.5x | 24.6x | 7259 KB / 8557 KB |
| copyPages: us_constitution x 3 into a new doc | 27.2 ms | 1.3 ms | 3.3 ms | 20.5x | 8.2x | 1082 KB / 1128 KB |
| forms: fill every text field (fancy_fields) | 28.8 ms | 1.2 ms | 2.7 ms | 24.5x | 10.8x | 89 KB / 122 KB |
| forms: load + save 726-field combed form | 53.4 ms | 1.0 ms | 1.6 ms | 56.1x | 33.8x | 207 KB / 568 KB |
| forms: flatten (form_to_flatten) | 10.6 ms | 0.3 ms | 0.4 ms | 31.6x | 24.5x | 31 KB / 37 KB |
| module load | 45.0 ms | 11.8 ms | 29.4 ms |  |  |  |
| peak RSS | 512 MB | 540 MB | 694 MB |  |  |  |

Run 2:

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm | native speedup | wasm speedup | size pdf-lib / bm-pdf |
|---|---|---|---|---|---|---|
| create: 100 pages of text | 55.1 ms | 1.7 ms | 5.7 ms | 31.7x | 9.6x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 339 ms | 8.9 ms | 17.0 ms | 38.1x | 19.9x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 119 ms | 1.0 ms | 3.1 ms | 115.9x | 37.7x | 585 KB / 623 KB |
| custom font: TTF subset, 20 pages | 202 ms | 2.4 ms | 9.9 ms | 82.8x | 20.4x | 15 KB / 113 KB |
| load + save: normal.pdf (78 KB) | 4.9 ms | 0.1 ms | 1.7 ms | 35.3x | 2.9x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 1296 ms | 38.9 ms | 43.4 ms | 33.3x | 29.9x | 21913 KB / 22485 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 560 ms | 13.8 ms | 25.3 ms | 40.6x | 22.2x | 7259 KB / 8557 KB |
| copyPages: us_constitution x 3 into a new doc | 23.2 ms | 0.7 ms | 3.2 ms | 31.6x | 7.3x | 1082 KB / 1128 KB |
| forms: fill every text field (fancy_fields) | 27.2 ms | 1.0 ms | 2.4 ms | 26.7x | 11.1x | 89 KB / 122 KB |
| forms: load + save 726-field combed form | 47.9 ms | 0.8 ms | 1.6 ms | 58.3x | 30.7x | 207 KB / 568 KB |
| forms: flatten (form_to_flatten) | 8.0 ms | 0.3 ms | 0.4 ms | 24.6x | 18.3x | 31 KB / 37 KB |
| module load | 50.9 ms | 8.0 ms | 32.7 ms |  |  |  |
| peak RSS | 509 MB | 547 MB | 676 MB |  |  |  |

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

## Where the time goes, and the limits

- **Below or near 30x (native)**: fill every field (24-28x), and in some runs 100 pages of text (24-32x), copyPages (20-34x), flatten (25-34x) and normal.pdf (27-40x). Each takes 0.3-1.7 ms, so the median of 15 runs moves by a few tenths of a millisecond with machine noise. Instruction counts (callgrind, native code only, per run) are steadier:

  | Scenario | Native instructions |
  |---|---|
  | copyPages | about 3.6M |
  | fill every field | about 4.9M |
  | flatten | about 1.8M |
  | 100 pages of text | about 10.8M |

  This machine retires roughly 1-3.5 instructions per nanosecond on this code.
- **Fill every field** spends about a quarter of its native work inflating: 14 object streams and 11 cross-reference streams per load, because the file has 11 incremental revisions. Most containers hold objects that a later revision replaced, so save must decode and rewrite them; keeping them would put stale objects back in the output. The inflater is table-driven at about 15 instructions per output byte. Small streams are dominated by building Huffman tables. Field listing, appearance layout (JavaScript, as in pdf-lib) and the Node-API conversions of field infos and layouts make up the rest.
- **Memory**: each run allocates fresh native memory (the copied input, parsed objects, the output). That memory goes back to the allocator only when V8 finalizes the documents. Reporting it to V8 as external memory was tried: V8 then collects more often, and copyPages got slower (1.35-1.6 ms against 0.7-1.05 ms), so it is not done.
- **The build is ReleaseSafe**, with bounds checks, because the parser reads untrusted input. Hot loops whose bounds are checked up front disable runtime safety locally, and allocations that are written in full skip the 0xAA fill.
- **Input bytes are copied on load.** Referencing the caller's ArrayBuffer instead would save the copy, but a detached or transferred buffer would leave dangling pointers.
- **Load/save of large files** parses lazily: load indexes the cross-reference data and checks object headers; save copies unmodified objects verbatim. What is left is mostly moving bytes and walking the cross-reference table.
- **Shapes and standard-font text** cross as packed numbers (shapes in one call per batch); text still converts its string per call.
- **Images**: PNG embedding is dominated by deflating the decoded pixel planes the first time (fastest deflate level, so image data is about 8% larger than at level 6).
- **Custom fonts**: shaping and subsetting are fontkit (JavaScript), as in pdf-lib; repeated text and repeated subsets are cached per font.
