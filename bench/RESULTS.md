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
| create: 100 pages of text | 53.8 ms | 2.2 ms | 6.0 ms | 24.7x | 8.9x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 280 ms | 8.3 ms | 15.9 ms | 33.7x | 17.6x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 94.7 ms | 0.9 ms | 4.1 ms | 107.0x | 23.3x | 585 KB / 623 KB |
| custom font: TTF subset, 20 pages | 158 ms | 1.8 ms | 11.7 ms | 89.4x | 13.5x | 15 KB / 113 KB |
| load + save: normal.pdf (78 KB) | 4.7 ms | 0.1 ms | 1.6 ms | 47.4x | 2.9x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 1253 ms | 35.9 ms | 44.2 ms | 34.9x | 28.3x | 21913 KB / 22485 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 566 ms | 18.0 ms | 25.3 ms | 31.4x | 22.3x | 7259 KB / 8557 KB |
| copyPages: us_constitution x 3 into a new doc | 26.0 ms | 1.0 ms | 3.4 ms | 25.6x | 7.6x | 1082 KB / 1126 KB |
| forms: fill every text field (fancy_fields) | 23.9 ms | 1.1 ms | 3.0 ms | 21.2x | 8.0x | 89 KB / 122 KB |
| forms: load + save 726-field combed form | 53.0 ms | 0.7 ms | 1.7 ms | 73.7x | 31.9x | 207 KB / 568 KB |
| forms: flatten (form_to_flatten) | 9.0 ms | 0.3 ms | 0.6 ms | 29.3x | 16.1x | 31 KB / 37 KB |
| module load | 46.7 ms | 17.1 ms | 28.5 ms |  |  |  |
| peak RSS | 537 MB | 589 MB | 575 MB |  |  |  |

Run 2:

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm | native speedup | wasm speedup | size pdf-lib / bm-pdf |
|---|---|---|---|---|---|---|
| create: 100 pages of text | 52.7 ms | 1.7 ms | 6.6 ms | 31.5x | 8.0x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 268 ms | 8.0 ms | 18.3 ms | 33.6x | 14.6x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 104 ms | 1.2 ms | 3.2 ms | 89.8x | 32.4x | 585 KB / 623 KB |
| custom font: TTF subset, 20 pages | 186 ms | 1.7 ms | 12.8 ms | 106.9x | 14.5x | 15 KB / 113 KB |
| load + save: normal.pdf (78 KB) | 5.0 ms | 0.1 ms | 2.5 ms | 44.8x | 2.0x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 1193 ms | 34.6 ms | 51.6 ms | 34.5x | 23.1x | 21913 KB / 22485 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 577 ms | 16.7 ms | 32.7 ms | 34.5x | 17.7x | 7259 KB / 8557 KB |
| copyPages: us_constitution x 3 into a new doc | 28.4 ms | 1.7 ms | 4.4 ms | 16.8x | 6.4x | 1082 KB / 1126 KB |
| forms: fill every text field (fancy_fields) | 29.6 ms | 1.3 ms | 3.8 ms | 22.0x | 7.9x | 89 KB / 122 KB |
| forms: load + save 726-field combed form | 55.4 ms | 1.1 ms | 1.8 ms | 50.5x | 31.5x | 207 KB / 568 KB |
| forms: flatten (form_to_flatten) | 13.0 ms | 0.4 ms | 0.8 ms | 29.3x | 16.1x | 31 KB / 37 KB |
| module load | 47.7 ms | 12.6 ms | 34.2 ms |  |  |  |
| peak RSS | 532 MB | 615 MB | 583 MB |  |  |  |

## Browser

Chromium 158.0.8127.88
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

## Where the time goes, and the limits

- **Below 30x (native)**: copyPages (17-26x), fill every field (21-22x) and flatten (~29x). All three take 0.3-1.7 ms, so a run is dominated by fixed costs and by memory. Every run allocates fresh native memory: the copied input, parsed objects and the output; for copyPages that is about 2 MB, roughly 550 page faults. That memory goes back to the allocator only when V8 finalizes the documents, which does not happen within 15 runs. With a GC forced between runs, outside the timing, copyPages takes about 0.9 ms instead of 1.6 ms. The remaining native work is spread thin across parsing, inflating object streams and serializing: no function takes more than 8% of the instructions. pdf-lib's memory comes from the JS heap, which young-generation GC recycles.
- **The build is ReleaseSafe**, with bounds checks, because the parser reads untrusted input. Hot loops whose bounds are checked up front disable runtime safety locally, and allocations that are written in full skip the 0xAA fill.
- **Input bytes are copied on load.** Referencing the caller's ArrayBuffer instead would save the copy, but a detached or transferred buffer would leave dangling pointers.
- **Load/save of large files** parses lazily: load indexes the cross-reference data and checks object headers; save copies unmodified objects verbatim. What is left is mostly moving bytes and walking the cross-reference table. Native finalizers run from the event loop after garbage collection, so a loop that loads many large files also pays GC pauses in some iterations.
- **Shapes and standard-font text**: calls are batched (shapes cross as packed numbers in one call per batch); text pays one Node-API call per `drawText` (options object and the string).
- **Images**: PNG embedding is dominated by deflating the decoded pixel planes the first time (fastest deflate level, so image data is about 8% larger than at level 6).
- **Custom fonts**: shaping and subsetting are fontkit (JavaScript), as in pdf-lib; repeated text and repeated subsets are cached per font.
- **Output size**: new content streams are not compressed (larger files for drawing-heavy documents), and the uncompressed cross-reference stream keeps saves of object-stream files cheap.
