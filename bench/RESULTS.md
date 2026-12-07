# Benchmark results

Run on 2026-12-07 (full rerun after the WebAssembly copier changes; the host was busy, so pdf-lib's own times are 40–70% above the previous rerun), Node v22.23.5, 4 vCPU Linux container (shared and noisy: the same scenario varies by up to ±30% between runs); median of 15 runs after one warm-up.
pdf-lib 1.17.1 with default save options (object streams + compressed content). bm-pdf with defaults: a loaded file keeps its unmodified objects byte for byte (and its object streams, behind an uncompressed cross-reference stream); new page content is written uncompressed.

Reproduce: `npm run build && npm run build:wasm && npm run build:browser`, then `node bench/compare.cjs 15`, `node bench/run-browser.cjs` and `node bench/lowlevel.cjs 10` (assets from `reference/pdf-lib/assets`, or set `BENCH_ASSETS`). The engine alone, without JS: `zig build bench -Doptimize=ReleaseSafe`, then `zig-out/bin/bench-load-save <file.pdf>`, `--text`, `--shapes`, `--png <file.png>`, `--copy <file.pdf>`, `--flatten <file.pdf>`, `--parse <file.pdf>` (parse every object) or `--context-copy <file.pdf>` (the engine part of copying every page with `PDFObjectCopier`). The same benchmark as WebAssembly: `zig build bench -Dtarget=wasm32-wasi -Doptimize=ReleaseSmall -p zig-out/bench-wasm`, then `node bench/zig/wasi.cjs zig-out/bench-wasm/bin/bench-load-save.wasm --context-copy <file.pdf>`.

Every scenario runs repeatedly in one process, so caches that a real application would also hit are warm after the first run:

- **custom font** and **images**: embedding the same font file or PNG again reuses the work done the first time (fonts by content hash, shared fontkit shaping/subset caches; the last few PNGs by full content comparison, decoded and compressed planes). The first embedding of a font or PNG costs what it always did (fontkit and deflate): about 25 ms for the TTF and 20 ms for the PNG here.
- **copyPages**: the source document's parsed copy is reused by later `copyPages` calls while the source is unchanged (the scenario copies three times per run).
- **load/save of large files**: freed large buffers are kept for the next load or save (up to 8 buffers, 256 MiB), so repeated large loads do not pay fresh page faults.

## 2026-12-07: PDFObjectCopier under WebAssembly

Loading with_large_page_count.pdf and copying every page (`copier.copy(src.getPage(i).node)` and `register` for each, 756 pages), median of 8 interleaved process pairs of 15 runs each, against the previous commit (the machine was busy: absolute times are higher than in the tables below):

| | before | after |
|---|---|---|
| WebAssembly: copy every page | 52.1 ms | **36.6 ms** (−30%) |
| native: copy every page | 37.2 ms | 34.0 ms (−9%) |
| engine alone under WebAssembly (`--context-copy` built for wasm32-wasi, ReleaseSmall, best of 20) | 16.6–17.5 ms | 12.2–13.8 ms (−26%) |
| engine instructions, ReleaseSmall on x86-64 without `memcpy`, load + copy, 20 rounds (callgrind) | 2.844 G | 2.212 G (−22%) |
| engine instructions, ReleaseSafe on x86-64, load + copy, 20 rounds (callgrind) | 2.414 G | 2.158 G (−11%) |

Load and save times are unchanged; the saved bytes are the same as before (native and WebAssembly, with_large_page_count, us_constitution, with_annots and normal.pdf, through `PDFObjectCopier` and `copyPages`).

- The WebAssembly module is built for size, so the compiler calls small helpers it would otherwise inline. On the copy's paths those calls cost more than the work: dictionary-key and name comparisons (`std.mem.eql`), the arena allocations behind `Allocator.alloc`, `ArrayList.append` for each parsed array item, dictionary entry and found reference, and whitespace skipping between tokens are now written inline; packed values reserve their bytes once instead of appending piece by piece.
- The copier's map from source to copied references is indexed by object number (references of generation 0, nearly all) instead of hashed, and is looked up once per newly reached object instead of twice. Maps keyed by object number that hashed with wyhash use the one-multiply hash.
- Under emnapi each call and each argument crossing between JS and WebAssembly is a call of its own. `context.register` is one engine call returning a plain number (it was three, passing reference objects), `getPage(i)` takes the page count from the cached page list, and the two per-page calls of the copy read their arguments from a small area of linear memory that JS writes.
- The WebAssembly module grew by 7 KB (3 KB gzipped).

The engine benchmark runs under Node.js's WASI with `node bench/zig/wasi.cjs` (see the file). Node 22's V8 sometimes crashes in garbage collection there while the module grows its memory (a host crash, also with explicit bounds checks; the ReleaseFast build hits it most); such runs are rerun.

## 2026-12-07: PDFObjectCopier's JS side and lent-object retries

Copying every page of with_large_page_count.pdf after reading every page (`src.getPages().map(p => p.node)`, then `copier.copy(node)` for each), median of 6 interleaved rounds of 21 runs each, against the previous commit:

| | before | after |
|---|---|---|
| native: copy every page | 17.0 ms | **13.5 ms** (−21%) |
| native: of which in the engine | 10.1 ms | 8.6 ms |
| native: of which in JS | 6.7 ms | 4.6 ms |
| native: reading every page's node | 6.2 ms | 5.7 ms |
| WebAssembly: copy every page | 22.7 ms | **19.1 ms** (−16%) |
| WebAssembly: reading every page's node | 9.6 ms | 8.6 ms |

- A copy that reaches objects JS has lent out (here the first page's annotations reach almost every page, all read beforehand) stops so JS can check them for edits. The engine used to undo that copy and number everything again on the retry; it now keeps the copy numbered and finishes it when the retry comes with nothing changed since (same document version and graph view, nothing numbered in between). Any other copy, or an error in the JS check, undoes it as before.
- `copyPDFPage` builds the page's copy directly instead of cloning the page and then copying the clone; plain dictionaries and arrays are copied in one pass; each object is looked up once in the copier's map; references are checked first.
- Names read from the engine are found by their bytes in a small cache, without making a string and looking it up.

## 2026-12-07: parser summaries for the copier

The parser now notes, for each object it reads from the file, whether the object holds references, strings or page-tree dictionaries (/Type /Page, /Pages or /Catalog). The engine's copier uses that instead of walking each object three times: it no longer searches every object it reads for page-tree dictionaries, skips the reference walk for objects without references, and shares objects without references or strings (streams included) instead of copying them. In the parser, dictionary and array items that are names or plain integers are read without a recursive call, a repeated-key check is skipped for keys whose length and first byte no earlier key had, and names are scanned with one table lookup per byte.

Measured on with_large_page_count.pdf (756 pages):

| | before | after |
|---|---|---|
| engine instructions, load + copy every page, 20 rounds (callgrind, `--context-copy`) | 2.570 G | 2.420 G (−5.8%) |
| engine instructions, load + parse every object, 20 rounds (`--parse`) | 1.617 G | 1.628 G (+0.7%, the notes) |
| WebAssembly: engine part of copying every page from JS (min of 15, median of 5 rounds) | 17.5 ms | 15.3 ms (−13%) |
| WebAssembly: copy every page from JS | 22.6 ms | 20.9 ms (−7%) |
| native: engine part of copying every page from JS | 11.8 ms | 11.3 ms (−4%) |
| native: copy every page from JS | 17.1 ms | 17.1 ms |

On native the copy is now mostly the JS side (building the page objects); in the same rounds pdf-lib's copy took 44.5 ms. The WebAssembly module grew by about 2 KB gzipped.

## 2026-12-07: low-level PDFObjectCopier

Between two documents, `PDFObjectCopier` now copies each reference (with everything it references) in the engine: the same objects the JS context would return, numbered in the same order (the saved output is byte for byte the JS copier's on every pdf-lib test PDF), without building every source object in JS. Pending JS edits to objects the copy reaches are written first, as `lookup()` would see them; an object is checked only when the copy reaches it. Copied stream data shares the source file's bytes.

Copy 100 pages of with_large_page_count.pdf (8.5 MB, 756 pages) with `copier.copy(page.node)`, median of 12 runs:

| | pdf-lib | bm-pdf before | bm-pdf native | bm-pdf wasm |
|---|---|---|---|---|
| load | 337 ms | 6.6 ms | 6.8 ms | 11.7 ms |
| copy 100 pages | 35–40 ms | 398 ms | **10–13 ms** | 15–18 ms |
| save | 209 ms | 41 ms | **6 ms** | 9 ms |
| peak RSS, 12 rounds without explicit GC | 252 MB | 532 MB | 326 MB | 211 MB |

Every page (756), copy only, median of 5 interleaved rounds: pdf-lib 59 ms, bm-pdf native 30–36 ms, wasm 37–39 ms (wasm was 81–85 ms before the changes listed below, 55 ms before the page and memory-growth changes and 45 ms before the reference-map and number changes). With load and save (`node bench/compare.cjs`): pdf-lib 542–590 ms, native 49–55 ms (11x), wasm 72–80 ms (7.5x); in Chromium pdf-lib 949 ms, wasm 78 ms (12x).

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

The low-level API, now bm-pdf's own code (`lowlevel/`), against pdf-lib's same classes: `node bench/lowlevel.cjs 10` (median of 10, one process per engine), rerun 2026-12-07 after the WebAssembly copier changes (the host was busy: pdf-lib's own times are 40–80% above the previous rerun, so compare ratios rather than times). The copier row was 758 ms (pdf-lib), 892 ms (native) and 1702 ms (wasm) in the first run of this section, before the engine copied references:

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm |
|---|---|---|---|
| PDFParser: parse normal.pdf (78 KB) | 5.2 ms | 3.6 ms | 5.5 ms |
| PDFParser: parse with_large_page_count (8.5 MB) | 390 ms | 256 ms | 328 ms |
| context.flateStream: deflate 1.4 MB content | 14.8 ms | 8.1 ms | 10.5 ms |
| PngEmbedder.for + embed | 156 ms | 78.4 ms | 113 ms |
| JpegEmbedder.for + embed | 0.02 ms | 0.02 ms | 0.03 ms |
| svgPathToOperators (1000 commands) | not exported | 2.2 ms | 3.6 ms |
| PDFObjectCopier: load + copy 100 pages | 652 ms | 23.0 ms | 42.5 ms |
| peak RSS | 187 MB | 450 MB | 351 MB |

Fixed while measuring: a lookup of an object the context had already lent out read it back from the engine every time, and each `getPage(i)` re-serialized every lent object, so copying 100 loaded pages with `PDFObjectCopier` took 11.7 s (pdf-lib: 0.76 s); it now takes about 0.9 s. `PDFParser`'s fallback search for `endstream` went from 820 ms to about 430 ms on the 8.5 MB file. Memory: after 40 rounds of that copy scenario RSS stays at about 624 MB from round 10 on (the engine's retained buffers, not a leak); `node --expose-gc bench/soak.cjs 500` levels off at about 159 MB RSS, 10 MB heap.

## Node.js

Two runs of `node bench/compare.cjs 15` back to back on the latest build (2026-12-07). The host was busy during both (pdf-lib's own times are 40–70% above the previous rerun, and bm-pdf's move with them), so the ratios are the figures to compare. Every scenario except the `PDFObjectCopier` one is above 28x on native; the shortest ones (normal.pdf, fill every field, flatten: 0.2–1 ms) move between 30x and 46x from run to run. `PDFObjectCopier: every page` (load, copy all 756 pages with `copier.copy(page.node)`, save) is 11.4–13.4x native and 8.3–10.5x WebAssembly (was 12.5x and 7.6–8.6x): loading and saving are as fast as in the other scenarios, and the copy itself (`getPage` + `copy` + `register` for every page: about 30 ms native, 36 ms WebAssembly in the quietest run) is about 2.5x and 2x faster than pdf-lib's (75 ms in that run), which has parsed every object at load while bm-pdf parses them during the copy.

Peak RSS (about 740 MB native, 730 MB wasm; pdf-lib 500–525 MB) includes the PDFObjectCopier scenario's 16 runs in the same process; `node --expose-gc bench/soak.cjs 500` levels off at about 159 MB RSS, 10 MB heap.

Run 1:

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm | native speedup | wasm speedup | size pdf-lib / bm-pdf |
|---|---|---|---|---|---|---|
| create: 100 pages of text | 87.9 ms | 2.4 ms | 10.5 ms | 36.4x | 8.4x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 458 ms | 16.4 ms | 27.2 ms | 28.0x | 16.8x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 157 ms | 0.6 ms | 2.6 ms | 256.2x | 59.6x | 585 KB / 623 KB |
| custom font: TTF subset, 20 pages | 246 ms | 3.8 ms | 30.0 ms | 64.2x | 8.2x | 15 KB / 113 KB |
| load + save: normal.pdf (78 KB) | 9.5 ms | 0.2 ms | 0.9 ms | 45.8x | 10.4x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 1675 ms | 25.8 ms | 58.8 ms | 65.0x | 28.5x | 21913 KB / 22485 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 802 ms | 15.9 ms | 43.5 ms | 50.6x | 18.4x | 7259 KB / 8557 KB |
| copyPages: us_constitution x 3 into a new doc | 45.0 ms | 0.9 ms | 2.6 ms | 48.6x | 17.2x | 1082 KB / 1128 KB |
| PDFObjectCopier: every page of with_large_page_count.pdf | 933 ms | 82.0 ms | 112 ms | 11.4x | 8.3x | 7206 KB / 8264 KB |
| forms: fill every text field (fancy_fields) | 36.5 ms | 1.0 ms | 2.7 ms | 35.4x | 13.4x | 89 KB / 122 KB |
| forms: load + save 726-field combed form | 80.0 ms | 0.8 ms | 2.6 ms | 94.4x | 31.2x | 207 KB / 568 KB |
| forms: flatten (form_to_flatten) | 10.4 ms | 0.3 ms | 0.8 ms | 33.7x | 13.5x | 31 KB / 37 KB |
| module load | 160 ms | 24.3 ms | 64.1 ms |  |  |  |
| peak RSS | 501 MB | 742 MB | 729 MB |  |  |  |

Run 2:

| Scenario | pdf-lib | bm-pdf native | bm-pdf wasm | native speedup | wasm speedup | size pdf-lib / bm-pdf |
|---|---|---|---|---|---|---|
| create: 100 pages of text | 82.1 ms | 2.2 ms | 7.5 ms | 36.8x | 10.9x | 41 KB / 335 KB |
| create: 50 pages x 300 shapes | 457 ms | 16.1 ms | 17.3 ms | 28.4x | 26.4x | 460 KB / 2317 KB |
| images: JPG + PNG(alpha) on 20 pages | 145 ms | 0.6 ms | 1.9 ms | 225.7x | 75.6x | 585 KB / 623 KB |
| custom font: TTF subset, 20 pages | 332 ms | 3.8 ms | 15.2 ms | 86.6x | 21.8x | 15 KB / 113 KB |
| load + save: normal.pdf (78 KB) | 6.5 ms | 0.2 ms | 0.6 ms | 30.6x | 11.7x | 66 KB / 76 KB |
| load + edit + save: bixby_guide.pdf (24 MB) | 1564 ms | 31.6 ms | 65.2 ms | 49.5x | 24.0x | 21913 KB / 22485 KB |
| load + save: with_large_page_count.pdf (8.5 MB) | 932 ms | 17.7 ms | 39.8 ms | 52.5x | 23.4x | 7259 KB / 8557 KB |
| copyPages: us_constitution x 3 into a new doc | 32.3 ms | 1.0 ms | 2.8 ms | 32.7x | 11.7x | 1082 KB / 1128 KB |
| PDFObjectCopier: every page of with_large_page_count.pdf | 963 ms | 72.1 ms | 91.4 ms | 13.4x | 10.5x | 7206 KB / 8264 KB |
| forms: fill every text field (fancy_fields) | 33.1 ms | 1.0 ms | 2.7 ms | 34.4x | 12.2x | 89 KB / 122 KB |
| forms: load + save 726-field combed form | 89.1 ms | 0.8 ms | 2.6 ms | 117.6x | 34.6x | 207 KB / 568 KB |
| forms: flatten (form_to_flatten) | 10.7 ms | 0.3 ms | 0.9 ms | 32.7x | 12.5x | 31 KB / 37 KB |
| module load | 80.3 ms | 22.2 ms | 38.4 ms |  |  |  |
| peak RSS | 525 MB | 735 MB | 725 MB |  |  |  |

## Browser

`node bench/run-browser.cjs`, Chromium 158.0.8127.88. The browser build is one module: 108 KB of JavaScript and 297 KB of WebAssembly gzipped (405 KB; pdf-lib: 202 KB). The WebAssembly module is built with ReleaseSmall and has its own allocator, which grows linear memory in large steps (see the PDFObjectCopier section above). Library load (fetching and compiling the engine) varied between 30 and 57 ms in quieter runs; on this busy host it took 80–90 ms (pdf-lib: 27–34 ms). Of three runs, the table shows the one with the lowest bm-pdf times; in the other two `PDFObjectCopier` was 8.6x and 9.7x and the other scenarios moved by up to ±40%.

| Scenario | pdf-lib | bm-pdf (wasm) | speedup |
|---|---|---|---|
| create: 100 pages of text | 79.6 ms | 10.1 ms | 7.9x |
| create: 50 pages x 300 shapes | 349 ms | 29.7 ms | 11.7x |
| images: JPG + PNG(alpha) on 20 pages | 133 ms | 2.2 ms | 60.5x |
| custom font: TTF subset, 20 pages | 208 ms | 10.2 ms | 20.4x |
| load + save: normal.pdf (78 KB) | 10.2 ms | 0.6 ms | 17.0x |
| load + edit + save: bixby_guide.pdf (24 MB) | 2847 ms | 77.4 ms | 36.8x |
| load + save: with_large_page_count.pdf (8.5 MB) | 1168 ms | 44.1 ms | 26.5x |
| copyPages: us_constitution x 3 into a new doc | 45.5 ms | 6.6 ms | 6.9x |
| PDFObjectCopier: every page of with_large_page_count.pdf | 1291 ms | 104 ms | 12.4x |
| forms: fill every text field (fancy_fields) | 67.7 ms | 2.1 ms | 32.2x |
| forms: load + save 726-field combed form | 102 ms | 6.6 ms | 15.5x |
| forms: flatten (form_to_flatten) | 18.8 ms | 0.9 ms | 20.9x |
| library load (incl. wasm compile) | 26.9 ms | 91.3 ms | |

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
