# Benchmark results

Run on 2026-12-06, Node v22.23.5, 4 vCPU Linux container; median of 5 runs after one warm-up.
pdf-lib 1.17.1 with default save options (object streams + compressed content); bm-pdf with defaults (classic xref, uncompressed new page content).

Reproduce: `npm run build && npm run build:wasm && npm run build:browser`, then `node bench/compare.cjs` and `node bench/run-browser.cjs` (assets from `reference/pdf-lib/assets`, or set `BENCH_ASSETS`).

## Node.js

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm | native speedup | wasm speedup | size pdf-lib / bm-pdf |
|---|---|---|---|---|---|---|
| create: 100 pages of text | 58.9 ms | 21.3 ms | 49.6 ms | 2.8x | 1.2x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 296 ms | 120 ms | 351 ms | 2.5x | 0.8x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 99.4 ms | 46.7 ms | 72.6 ms | 2.1x | 1.4x | 585 KB / 594 KB |
| custom font: TTF subset, 20 pages | 245 ms | 160 ms | 161 ms | 1.5x | 1.5x | 15 KB / 112 KB |
| load + save: normal.pdf (78 KB) | 5.3 ms | 0.6 ms | 1.0 ms | 8.8x | 5.3x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 1128 ms | 218 ms | 204 ms | 5.2x | 5.5x | 21913 KB / 30311 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 564 ms | 66.6 ms | 81.5 ms | 8.5x | 6.9x | 7259 KB / 8543 KB |
| copyPages: us_constitution x 3 into a new doc | 25.0 ms | 5.4 ms | 15.2 ms | 4.6x | 1.7x | 1082 KB / 1121 KB |
| forms: fill every text field (fancy_fields) | 25.4 ms | 4.6 ms | 16.4 ms | 5.5x | 1.6x | 89 KB / 123 KB |
| forms: load + save 726-field combed form | 64.4 ms | 7.0 ms | 12.8 ms | 9.2x | 5.0x | 207 KB / 565 KB |
| forms: flatten (form_to_flatten) | 8.0 ms | 1.1 ms | 5.2 ms | 7.1x | 1.5x | 31 KB / 38 KB |
| module load | 47.8 ms | 8.9 ms | 26.3 ms |  |  |  |
| peak RSS | 483 MB | 1199 MB | 1052 MB |  |  |  |

## Browser

Chromium 158.0.8127.88
| Scenario | pdf-lib | bm-pdf (wasm) | speedup |
|---|---|---|---|
| create: 100 pages of text | 64.5 ms | 42.9 ms | 1.5x |
| create: 50 pages x 300 shapes | 259 ms | 321 ms | 0.8x |
| images: JPG + PNG(alpha) on 20 pages | 97.5 ms | 67.3 ms | 1.4x |
| custom font: TTF subset, 20 pages | 143 ms | 209 ms | 0.7x |
| load + save: normal.pdf (78 KB) | 7.5 ms | 1.2 ms | 6.2x |
| load + edit + save: bixby_guide.pdf (24 MB) | 2518 ms | 234 ms | 10.8x |
| load + save: with_large_page_count.pdf (8.5 MB) | 981 ms | 84.0 ms | 11.7x |
| copyPages: us_constitution x 3 into a new doc | 39.1 ms | 6.9 ms | 5.7x |
| forms: fill every text field (fancy_fields) | 61.2 ms | 6.0 ms | 10.2x |
| forms: load + save 726-field combed form | 96.9 ms | 7.3 ms | 13.3x |
| forms: flatten (form_to_flatten) | 18.7 ms | 1.5 ms | 12.5x |
| library load (incl. wasm compile) | 22.2 ms | 49.4 ms | |
