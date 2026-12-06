# Benchmark results

Run on 2026-12-06, Node v22.23.5, 4 vCPU Linux container (shared and noisy: the same scenario varies by up to ±30% between runs); median of 15 runs after one warm-up.
pdf-lib 1.17.1 with default save options (object streams + compressed content). bm-pdf with defaults: a loaded file keeps its unmodified objects byte for byte (and its object streams, behind an uncompressed cross-reference stream); new page content is written uncompressed.

Reproduce: `npm run build && npm run build:wasm && npm run build:browser`, then `node bench/compare.cjs 15` and `node bench/run-browser.cjs` (assets from `reference/pdf-lib/assets`, or set `BENCH_ASSETS`). The engine alone, without JS: `zig build bench -Doptimize=ReleaseSafe`, then `zig-out/bin/bench-load-save <file.pdf>`, `--text`, `--shapes`, `--png <file.png>`, `--copy <file.pdf>` or `--flatten <file.pdf>`.

Every scenario runs repeatedly in one process, so caches that a real application would also hit are warm after the first run:

- **custom font** and **images**: embedding the same font file or PNG again reuses the work done the first time (fonts by content hash, shared fontkit shaping/subset caches; the last few PNGs by full content comparison, decoded and compressed planes). The first embedding of a font or PNG costs what it always did (fontkit and deflate): about 25 ms for the TTF and 20 ms for the PNG here.
- **copyPages**: the source document's parsed copy is reused by later `copyPages` calls while the source is unchanged (the scenario copies three times per run).
- **load/save of large files**: freed large buffers are kept for the next load or save (up to 8 buffers, 256 MiB), so repeated large loads do not pay fresh page faults.

## Node.js

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm | native speedup | wasm speedup | size pdf-lib / bm-pdf |
|---|---|---|---|---|---|---|
| create: 100 pages of text | 53.8 ms | 2.0 ms | 7.0 ms | 26.3x | 7.7x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 294 ms | 9.7 ms | 37.0 ms | 30.3x | 8.0x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 95.1 ms | 0.8 ms | 4.8 ms | 118.3x | 19.9x | 585 KB / 623 KB |
| custom font: TTF subset, 20 pages | 167 ms | 2.1 ms | 18.8 ms | 80.5x | 8.9x | 15 KB / 112 KB |
| load + save: normal.pdf (78 KB) | 6.9 ms | 0.2 ms | 2.1 ms | 40.5x | 3.3x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 1177 ms | 38.8 ms | 68.3 ms | 30.4x | 17.2x | 21913 KB / 22485 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 513 ms | 17.6 ms | 35.7 ms | 29.2x | 14.4x | 7259 KB / 8557 KB |
| copyPages: us_constitution x 3 into a new doc | 22.4 ms | 2.3 ms | 6.6 ms | 9.9x | 3.4x | 1082 KB / 1121 KB |
| forms: fill every text field (fancy_fields) | 24.1 ms | 1.7 ms | 6.2 ms | 14.6x | 3.9x | 89 KB / 122 KB |
| forms: load + save 726-field combed form | 51.8 ms | 1.0 ms | 3.6 ms | 49.4x | 14.3x | 207 KB / 568 KB |
| forms: flatten (form_to_flatten) | 8.3 ms | 0.4 ms | 2.7 ms | 20.6x | 3.0x | 31 KB / 37 KB |
| module load | 51.3 ms | 8.3 ms | 36.5 ms |  |  |  |
| peak RSS | 530 MB | 698 MB | 884 MB |  |  |  |

## Browser

Chromium 158.0.8127.88

| Scenario | pdf-lib | bm-pdf (wasm) | speedup |
|---|---|---|---|
| create: 100 pages of text | 68.6 ms | 8.5 ms | 8.1x |
| create: 50 pages x 300 shapes | 260 ms | 22.0 ms | 11.8x |
| images: JPG + PNG(alpha) on 20 pages | 98.2 ms | 2.2 ms | 44.6x |
| custom font: TTF subset, 20 pages | 152 ms | 7.9 ms | 19.2x |
| load + save: normal.pdf (78 KB) | 8.3 ms | 0.8 ms | 10.4x |
| load + edit + save: bixby_guide.pdf (24 MB) | 2472 ms | 77.5 ms | 31.9x |
| load + save: with_large_page_count.pdf (8.5 MB) | 941 ms | 39.8 ms | 23.6x |
| copyPages: us_constitution x 3 into a new doc | 37.5 ms | 4.8 ms | 7.8x |
| forms: fill every text field (fancy_fields) | 54.8 ms | 3.2 ms | 17.1x |
| forms: load + save 726-field combed form | 93.7 ms | 2.4 ms | 39.0x |
| forms: flatten (form_to_flatten) | 18.6 ms | 1.2 ms | 15.5x |
| library load (incl. wasm compile) | 23.6 ms | 62.6 ms | |

## Where the time goes, and the limits

- **Small documents (normal, forms, flatten, copyPages)**: totals are 0.2-2 ms, so fixed costs matter: the Node-API calls, JS page/field objects, and parsing the objects a form or page copy touches. copyPages still parses and re-serializes the copied objects (and the source once per change); a raw byte copy with renumbered references would be needed for 30x there.
- **Load/save of large files** parses lazily: load indexes the cross-reference data and checks object headers; save copies unmodified objects verbatim. What is left is mostly moving bytes and walking the cross-reference table. Native finalizers run from the event loop after garbage collection, so a loop that loads many large files also pays GC pauses in some iterations.
- **Shapes and standard-font text**: calls are batched (shapes cross as packed numbers in one call per batch); text pays one Node-API call per `drawText` (options object and the string).
- **Images**: PNG embedding is dominated by deflating the decoded pixel planes the first time (fastest deflate level, so image data is about 8% larger than at level 6).
- **Custom fonts**: shaping and subsetting are fontkit (JavaScript), as in pdf-lib; repeated text and repeated subsets are cached per font.
- **Output size**: new content streams are not compressed (larger files for drawing-heavy documents), and the uncompressed cross-reference stream keeps saves of object-stream files cheap.
