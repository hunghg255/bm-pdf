# Benchmark results

Run on 2026-12-06, Node v22.23.5, 4 vCPU Linux container; median of 5 runs after one warm-up.
pdf-lib 1.17.1 with default save options (object streams + compressed content). bm-pdf with defaults: a loaded file keeps its unmodified objects byte for byte (and its object streams, behind an uncompressed cross-reference stream); new page content is written uncompressed.

Reproduce: `npm run build && npm run build:wasm && npm run build:browser`, then `node bench/compare.cjs` and `node bench/run-browser.cjs` (assets from `reference/pdf-lib/assets`, or set `BENCH_ASSETS`). The engine alone, without JS: `zig build bench -Doptimize=ReleaseFast`, then `zig-out/bin/bench-load-save <file.pdf>`, `--text` or `--png <file.png>`.

## Node.js

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm | native speedup | wasm speedup | size pdf-lib / bm-pdf |
|---|---|---|---|---|---|---|
| create: 100 pages of text | 52.0 ms | 3.4 ms | 7.9 ms | 15.1x | 6.6x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 278 ms | 17.3 ms | 47.8 ms | 16.1x | 5.8x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 93.5 ms | 25.8 ms | 54.0 ms | 3.6x | 1.7x | 585 KB / 623 KB |
| custom font: TTF subset, 20 pages | 159 ms | 30.4 ms | 49.2 ms | 5.2x | 3.2x | 15 KB / 112 KB |
| load + save: normal.pdf (78 KB) | 4.5 ms | 0.2 ms | 0.6 ms | 21.8x | 7.1x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 1082 ms | 48.1 ms | 78.9 ms | 22.5x | 13.7x | 21913 KB / 22485 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 507 ms | 22.2 ms | 41.2 ms | 22.8x | 12.3x | 7259 KB / 8557 KB |
| copyPages: us_constitution x 3 into a new doc | 24.3 ms | 2.8 ms | 12.2 ms | 8.6x | 2.0x | 1082 KB / 1121 KB |
| forms: fill every text field (fancy_fields) | 25.3 ms | 1.9 ms | 7.7 ms | 13.3x | 3.3x | 89 KB / 122 KB |
| forms: load + save 726-field combed form | 49.5 ms | 1.5 ms | 5.0 ms | 32.9x | 9.8x | 207 KB / 568 KB |
| forms: flatten (form_to_flatten) | 8.7 ms | 0.6 ms | 2.4 ms | 15.6x | 3.6x | 31 KB / 37 KB |
| module load | 54.3 ms | 7.1 ms | 24.1 ms |  |  |  |
| peak RSS | 488 MB | 653 MB | 579 MB |  |  |  |

## Browser

Chromium 158.0.8127.88

| Scenario | pdf-lib | bm-pdf (wasm) | speedup |
|---|---|---|---|
| create: 100 pages of text | 64.8 ms | 11.4 ms | 5.7x |
| create: 50 pages x 300 shapes | 245 ms | 36.9 ms | 6.6x |
| images: JPG + PNG(alpha) on 20 pages | 92.7 ms | 34.8 ms | 2.7x |
| custom font: TTF subset, 20 pages | 155 ms | 43.7 ms | 3.5x |
| load + save: normal.pdf (78 KB) | 8.5 ms | 0.9 ms | 9.4x |
| load + edit + save: bixby_guide.pdf (24 MB) | 2407 ms | 76.4 ms | 31.5x |
| load + save: with_large_page_count.pdf (8.5 MB) | 946 ms | 42.3 ms | 22.4x |
| copyPages: us_constitution x 3 into a new doc | 36.2 ms | 6.1 ms | 5.9x |
| forms: fill every text field (fancy_fields) | 52.9 ms | 4.3 ms | 12.3x |
| forms: load + save 726-field combed form | 90.1 ms | 2.5 ms | 36.0x |
| forms: flatten (form_to_flatten) | 17.2 ms | 0.9 ms | 19.1x |
| library load (incl. wasm compile) | 19.2 ms | 34.0 ms | |

## Where the time goes, and the limits

- **Load/save** parses lazily: load indexes the cross-reference data and checks object headers; save copies unmodified objects verbatim. What is left is mostly moving bytes: copying the input (callers may reuse their buffer after `load`) and writing a fresh output buffer. For bixby_guide.pdf (24 MB) the engine alone needs about 18 ms to load and 20 ms to save; on this machine, filling a fresh 24 MB buffer already costs 10-15 ms (page faults). A 100x speedup over pdf-lib (11 ms in Node) is below what copying the file in and out costs.
- **Shapes and standard-font text**: one Node-API call per drawing operation (about 0.3 µs natively, 1 µs under wasm) plus formatting the operators. Rectangle, ellipse and line options cross as packed numbers.
- **Images**: PNG embedding is dominated by deflating the decoded pixel planes (needed to split RGB from alpha); it uses the fastest deflate level, so image data is about 8% larger than at level 6. The native addon is built ReleaseSafe (bounds checks on), which costs this scenario about a third.
- **Custom fonts**: shaping is fontkit (JavaScript), as in pdf-lib. Word widths are cached per font and encoding skips GPOS (positioning never changes glyph ids), but fontkit's layout and subsetting remain most of the time.
- **Output size**: new content streams are not compressed (larger files for drawing-heavy documents), and the uncompressed cross-reference stream keeps saves of object-stream files cheap.
