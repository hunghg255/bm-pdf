# Rewrite scope and evidence

Goal: rewrite Hopding/pdf-lib using hunghg255/napi-zig. Completion requires the
full API and feature scope, not just new-document generation. Native Node and
WebAssembly/browser support both need verification before claiming parity with
pdf-lib's runtime coverage.

Reference snapshots inspected:

- napi-zig: `31c6d4aed9fd4511ab2f4e52c0c99dbb0ff6332f` (1.23.0).
- pdf-lib source: `93dd36e85aa659a3bca09867d2d8fac172501fbe`.
- npm pdf-lib 1.17.1: independent development test oracle.

## Work sequence

1. Native foundation: memory ownership, document lifecycle, page handles, classic
   PDF serialization, Latin standard-font text, primitive drawing, metadata.
   Implementation present; check results belong in the progress log below.
2. PDF object model and parser: names, strings, numbers, arrays, dictionaries,
   indirect references, streams, cross-reference tables/streams, object streams,
   incremental updates, malformed-input bounds, encryption behavior matching upstream.
3. Load/edit/save existing documents; inherited page attributes, boxes, content
   streams, preserve unknown objects, copy/insert/move pages across documents.
4. Complete drawing/color/operator APIs: grayscale/CMYK, transformations,
   opacity/blending, clipping, ellipses, SVG paths, graphics states.
5. All 14 standard fonts and their metrics/encodings; custom TTF/OTF embedding,
   fontkit integration, Unicode, subsetting, layout/word wrapping.
6. JPEG/PNG including alpha; embedded PDF pages; image/page scaling helpers.
7. AcroForm fields: text, checkbox, radio, dropdown, option list, button,
   signature; appearance streams, field traversal, update, removal, flattening.
8. Attachments, complete metadata including dates, viewer preferences, outlines
   and all public low-level exports identified in the upstream source inventory.
9. Public TypeScript compatibility, async behavior/event-loop responsiveness,
   native multi-platform packages, WebAssembly and browser runtime support.
10. Upstream API/test inventory with a per-item parity matrix, differential
    fixtures, independent parsing/rendering, malformed corpus, memory/lifetime
    stress, benchmarks and packaging smoke tests. Every parity claim needs
    corresponding evidence. Do not count unsupported errors as parity.

## Completion gates

The reproducible runtime baseline is in `docs/API_INVENTORY.md` and
`docs/API_INVENTORY.json` (`npm run api:inventory`, `npm run api:check`). This
baseline does not close the complete source/API/type/test-case inventory gate.

- Inventory every upstream export and public method from the reference source;
  implement and test its supported behavior or resolve a scope change explicitly
  with the user. No silent fallback to pdf-lib.
- Real native tests for all feature groups; upstream fixtures load/edit/save and
  rendered output comparisons; meaningful invalid-input and allocation checks.
- Browser/native platforms covered; public declarations compile upstream examples;
  published-package layout works in clean consumers.
- Retain required upstream license notices for any code/data ported in future.

## Progress log

- Initial workspace contained only `.agent-guard`; there was no existing rewrite.
- Both upstream repositories cloned under ignored `reference/` for source review.
- Initial native document engine and JavaScript facade implemented. Full rewrite
  is unfinished; images, font metrics/custom fonts, form editing APIs and runtime
  parity are still pending. Parser/load coverage is detailed below.
- Verified on Windows x64, Zig 0.17.0, Node 24.21.0: native addon build;
  3 Zig tests (including exhaustive allocation-failure injection); 4 Node tests
  loading the addon and validating output with pdf-lib 1.17.1; Zig formatting check.
- Additional independent check of `test-output/native.pdf`: pypdf strict parsing,
  Unicode title and extracted text; MuPDF extracted text and rasterized rectangle
  pixel color. This proves only the tested generation path, not load/edit parity.
- Added native object parser/serializer: numeric values, booleans/null, names with
  escapes, literal/hex strings, arrays/dictionaries and indirect references. Classic
  xref tables, sparse subsections, generations, incremental `/Prev` chains and
  free-entry tombstones are resolved; streams are bounded by direct/indirect Length.
  Nesting and cyclic xref/page trees/stream lengths fail with errors.
- `PDFDocument.load` now uses the native parser. Load/edit/save retains compressed
  stream bytes, form/attachment objects and unknown dictionary keys. Existing page
  references stay stable; inherited MediaBox/Resources/Rotate/CropBox are retained;
  overlay font names avoid source-resource collisions and original graphics state
  is isolated from new drawing. Metadata strings decode UTF-16 and PDFDocEncoding.
- Verified 7 Zig tests including allocation-failure injection across load/edit/save,
  and 14 Node tests including upstream-generated fixtures. Independently verified
  `test-output/edited.pdf` with pypdf strict parsing and MuPDF text/raster checks:
  source text survives, overlay appears, Unicode title survives, and a source
  transformation does not alter the new rectangle's position.
- Added native Flate decoding with zlib checksum validation, PNG predictors and
  8-bit TIFF prediction. Structural stream decoding is bounded per stream and in
  aggregate. Xref streams support `/W` defaults, sparse `/Index`, deleted objects,
  and compressed-object entries; hybrid supplements override same-revision table
  placeholders without overriding newer revisions.
- Object streams are decoded and indexed once, with validated `/N`, `/First`,
  object ids, offsets and xref indices. Expanded objects are emitted individually;
  superseded ObjStm/XRef containers are omitted to prevent sequential readers from
  replaying obsolete objects over newly edited dictionaries.
- Verified 9 Zig tests including exhaustive allocation failures through compressed
  load/rewrite/reload, and 20 Node tests. Tests include default pdf-lib saves,
  predictor fixtures, sparse/zero-width xrefs, hybrid/incremental precedence,
  malformed indices/offsets and invalid Flate/checksum data. `npm test` now rebuilds
  the native addon to avoid testing stale binaries.
- Independently verified `test-output/compressed-edited.pdf` with pypdf strict
  parsing and MuPDF: two pages, Unicode title, retained form value and exact binary
  attachment bytes, extracted original/overlay text and rasterized rectangle color.
- Still incomplete: structural filters beyond Flate, non-8-bit TIFF prediction,
  malformed-file recovery, encrypted-file handling parity and object-stream output.
  Existing form preservation is not implementation of form editing APIs.
- Added native page copying with recursive reference remapping, shared resource
  preservation, cycle handling and page-parent detachment. Copy batches are staged
  before committing, validate all indices, and own copied stream/name/string data
  independently of the donor. The current import path snapshots and reparses the
  donor in Zig before copying its selected graph; direct graph import optimization
  remains future performance work, not a JavaScript/pdf-lib fallback.
- `copyPages` returns detached destination-owned pages; `addPage`/`insertPage`
  accept same-document handles. Removed pages remain editable and reattachable,
  matching upstream (replaces the earlier invalidation behavior). Duplicate attached
  handles keep shared identity across save/load. All save paths now use the same
  object-graph serializer, including newly created documents.
- Added `copy()` for attached pages and currently implemented text metadata.
  Full creation/modification date and other public API parity remain pending;
  copying pages does not add source catalog forms/outlines to the destination.
- Verified 11 Zig tests and 27 Node tests. Copy coverage includes repeated/selected
  indices, detached edits, self-copy and multiple batches, annotation cycles and
  links between selected pages, shared image/font references, inherited geometry,
  unresolved source objects and transactional allocation-failure cleanup. Failure
  injection disables backing allocator resize/remap for deterministic allocation
  indices. A native lifetime test saves copied data after the donor is destroyed.
- Independently verified `test-output/copied.pdf` with pypdf strict parsing and
  MuPDF: selected page order, original and overlay text, no unselected page text,
  one shared image reference and a correctly rendered red image pixel.
- Added native grayscale and CMYK operators alongside RGB; exposed upstream color
  constructors/types/component helpers. Text supports rotate/xSkew/ySkew with the
  upstream text-matrix formula; rectangle/square transforms use translate, rotate
  and skew matrices. Added ellipse/circle cubic paths and ellipse rotation.
- Added fill/stroke opacity, the 12 upstream BlendMode values, line caps and dash
  patterns. ExtGState entries deduplicate within a page, avoid source resource-name
  collisions, and survive native load/copy. Drawing commits content and new graphics
  state entries together after validation and capacity allocation.
- Verified 12 Zig tests (including allocation failure through styled drawing and
  save/load) and 32 Node tests. Drawing tests cover color helper parity, matrix
  coefficients, state dictionary values/deduplication, copy/load collisions, invalid
  opacity/blend/dash inputs and rollback after invalid text.
- Independently compared `test-output/drawing-native.pdf` with the same scene
  produced by upstream in MuPDF: mean RGB absolute pixel error was approximately
  0.0000556 on the 300x400 test page. The scene includes grayscale/CMYK, alpha,
  Multiply blending, rotated rectangle/ellipse/text, skew, dashed round-cap lines
  and circles. pypdf strict parsing and extracted text also passed. This validates
  this scene only; broad rendering/API parity remains unfinished.
- Added native SVG path parsing/emission for absolute/relative M/L/H/V/C/S/Q/T/A/Z,
  repeated operands, scientific notation, adjacent numeric tokens and compact arc
  flags. Arc conversion handles rotation, radii correction, large/sweep flags,
  zero radii and coincident endpoints with finite PDF output. Q/T and reflected
  control behavior preserve upstream operator semantics.
- `drawSvgPath` integrates existing colors, border/dash/cap styling, opacity and
  blend states, plus scale/rotation and SVG's Y-axis flip. Default border painting,
  explicitly absent colors and scale-zero behavior have regression coverage.
- Verified 15 Zig tests and 38 Node tests. SVG coverage includes operand parity,
  rotated/relative/negative-radius arcs, near-quarter segmentation, mixed curve
  commands, malformed syntax and atomic allocation failure through save/load.
- Independently compared `test-output/svg-native.pdf` with the same upstream SVG
  scene in MuPDF: zero RGB pixel difference on the 400x500 sample. pypdf strict
  parsing also passed. This scene-specific evidence does not prove full API parity.
- Added `PDFOperator`, the upstream operator-name enumeration, numeric enums with
  reverse lookups, and every helper exported by upstream's operators module.
  Added filling/stroking color dispatch helpers and `PDFPage.pushOperators`.
  Formatting of operator tokens, numbers and names uses Zig; operands are fully
  serialized before native atomic stream append. Raw clipping, text, graphics
  state and marked-content operators survive native load/copy.
- Added basic PDFObject/Number/Name/String/HexString facades with clone, byte-copy
  and decode methods. Name pooling/escapes, UTF-16 text, PDFDocEncoding decoding and
  literal-string escape behavior are covered; string date helpers handle UTC and
  offsets. Native number formatting emits finite, non-exponent PDF numbers; this
  does not promise byte identity with upstream's tiny-number formatting quirks.
- Corrected high-level line-cap emission to preserve inherited raw operator state,
  matching upstream when raw and high-level drawing are interleaved.
- Verified 16 Zig tests and 44 Node tests. The operator test inventories every
  factory exported by the installed upstream operators module, compares operand
  values and enums, checks cloning/byte sizes, string/date decoding, raw/high-level
  interaction and rollback. Allocation injection covers raw operator append.
- Independently verified `test-output/operators-native.pdf` using pypdf strict
  parsing, text extraction and MuPDF raster comparison against an upstream scene:
  zero RGB pixel difference for clipping, raw text and line-cap inheritance.
- Still pending: full public object graph/context/array/dictionary/ref APIs, their
  mutation and serialization semantics, and broad low-level export parity.
- Added native content translate/scale wrappers and stream boundaries. Transforms
  retain upstream's current-stream behavior: later drawing stays inside the active
  wrappers until resetPosition opens a new stream. Nested transforms, empty streams,
  negative/zero factors and copied/loaded content have regression coverage.
- Added Media/Crop/Bleed/Trim/Art box getters/setters, default box resolution and
  selective resizing of matching explicit boxes. Signed/zero dimensions now retain
  upstream rectangle values instead of being normalized/rejected.
- Added native annotation scaling for Rect/RD/CL/Vertices/QuadPoints/L/InkList,
  preserving indirect aliases and sequential mutations across pages, including
  detached handles. Page scale stages content, box and annotation changes atomically.
  Annotation graph updates replay into a temporary save graph so repeated saves do
  not mutate the source graph or multiply scaling again. Optimizing replay for large
  annotation/event counts remains future performance work.
- Transform validation reached 18 Zig and 52 Node tests. Independently rendered
  test-output/transforms-native.pdf against the corresponding upstream two-page
  scene: zero RGB difference on both pages. Strict pypdf parsing, annotation Rect,
  whole-page dimensions and extracted text also passed.
- Added embedded data for all 14 standard fonts, native Unicode-to-byte encoding,
  glyph widths, kerning and vertical metrics. Symbol and ZapfDingbats omit WinAnsi
  overrides. PDFFont now supports encodeText, widthOfTextAtSize, heightAtSize,
  sizeAtHeight, getCharacterSet and embed; embedStandardFont is available.
- Metrics/encoding data is generated reproducibly from pinned standard-fonts 1.0.0,
  stored under src/font-data and decoded at Zig compile time. The npm source is a
  development-only generator/oracle. MIT and AFM notices are retained in
  THIRD_PARTY_NOTICES.md, also included in Zig package paths.
- Added native text cleaning, newline splitting and maxWidth wrapping, literal
  word-break rules and document defaultWordBreaks. Wrap measurement includes kerning,
  long tokens and trailing separators, matching upstream line encodings in tests.
- Verified 21 Zig and 57 Node tests, including all font character sets/encodings,
  widths/heights, representative kerning pairs, regenerated payloads, custom break
  rules, atomic invalid text and allocation failures through layout/drawing.
- Independently rendered test-output/fonts-native.pdf against the same upstream
  Latin wrapping/Greek/Symbol/ZapfDingbats scene: zero RGB pixel difference. pypdf
  strict parsing and extracted Latin/Greek text also passed.
- Still pending for fonts: custom TTF/OTF/fontkit embedding and subsetting, custom
  standard-font names, public font refs/context integration and remaining text layout
  helpers. The full rewrite remains unfinished.
- Added native JPEG marker inspection and byte-preserving DCT embedding for
  grayscale/RGB/CMYK and progressive frames. Added native static PNG decoding with
  CRC/zlib validation, bounded decompression, legal color types/depths, all row
  filters, split IDAT, palette/tRNS/alpha and Adam7. PNG output is native Flate
  RGB8 with optional gray8 soft masks; no runtime image dependency is used.
- Added PDFImage size/scale/scaleToFit, embedJpg/embedPng and drawImage with native
  rotation/skew, opacity/blending, shared image references and collision-free
  loaded/copied XObject resources. Input views/base64/ArrayBuffer are copied into
  native ownership; failed embedding/drawing leaves logical document state intact.
- Image-focused verification: 8 Node tests and 22 Zig tests, including exhaustive
  allocation failure through PNG decode/compress/embed/draw/save/reload. Independent
  strict pypdf parsing and MuPDF rendering of test-output/images-native.pdf against
  the upstream scene produced zero RGB difference. The scene includes PNG alpha,
  skew, rotation, Multiply and opacity plus RGB/gray/CMYK/progressive JPEGs.
- Full regression run after image integration: npm test passed all 22 Zig and
  65 Node tests; zig build and Zig formatting checks also passed on Windows x64.
- Explicit upstream divergences: packed Adam7 loses a filtered row in the upstream
  decoder; grayscale tRNS key zero is dropped by a truthiness check. Native output
  retains correct pixels/alpha in both cases, independently verified with Pillow.
  These are fixture-specific corrections, not a broad PNG parity claim.
- Image work remains incomplete: multi-frame APNG and fdAT-based single-frame
  variants, public image refs/context integration and broader malformed corpus.
- Added native embedPdf/embedPage/embedPages, PDFEmbeddedPage size/scale/embed and
  drawPage. Form XObjects carry BBox/Matrix/Resources and newline-separated decoded
  content. Drawing supports dimension-over-scale precedence, transforms, opacity
  and blending; upstream's default box ignores MediaBox origin and page rotation.
- Imported foreign page graphs own their bytes and preserve shared fonts/images;
  same-document sources observe edits until explicit embed/flush/save. Stable form
  references preserve pending nested dependencies when forms freeze out of order.
  Removed/detached source handles are supported. Import and freeze batches stage
  atomically, including allocator failures; source destruction has a lifetime test.
- Form content decoding handles unfiltered/Flate streams, arrays, indirect filters
  and parameter values, with per-form decoded-size bounds. Other content filters,
  compressed Form emission, public embedded-page refs/context mutation behavior
  and wider malformed-file coverage remain pending, not claimed as parity.
- Embedded-page focused validation: 8 Node tests; native suite now has 24 Zig tests.
  Strict pypdf parsing and MuPDF embedded-text extraction passed for
  test-output/embedded-pages-native.pdf. Both pages rendered with zero RGB pixel
  difference against the upstream scene, including clipping, nonzero MediaBox
  origin, ignored page rotation, nested forms, custom matrices, skew and blending.
- Full regression after embedded-page integration: npm test passed 24 Zig and
  73 Node tests; native build, Zig formatting and JavaScript syntax checks passed.
- Added native ASCIIHex/ASCII85/RunLength/LZW decoding and abbreviated filter names
  alongside Flate. Chained filters share bounded temporary ownership; final bytes
  survive scratch cleanup. Decoding caps output at 64 MiB per stream, 64 filters
  and 256 MiB aggregate stage output. Malformed characters, overflow, truncated
  runs/LZW, invalid codes and unsupported EarlyChange fail instead of emitting
  partial Forms or looping. An actual RunLength expansion-bomb test hits the cap.
- LZW supports both EarlyChange values, MSB-first 9-12-bit codes, clear/reset and
  next-code sequences. Tests include the published byte vector in Adobe's
  [PDF Reference 1.7, section 3.3](https://opensource.adobe.com/dc-acrobat-sdk-docs/pdfstandards/pdfreference1.7old.pdf#page=73).
  Fixture encoders clear full dictionaries as specified; accepting saturated
  dictionaries without clear is explicitly upstream tolerance, not a valid-encoder
  claim. MuPDF rejects those no-clear large fixtures; pypdf accepts EarlyChange 1.
- TIFF prediction now reconstructs component samples at 1/2/4/8/16 bits, including
  wrapping, row resets, multichannel stride and packed padding. Native PNG
  prediction remains available. This supersedes earlier pending entries for these
  five filter families and TIFF bit depths, not for unrelated parser recovery or
  public low-level APIs.
- Stream filter/parameter resolution is now shared by embedded pages and the
  structural parser. Tests cover every filter on xref/object streams, mixed chains,
  indirect object-stream filter arrays and parameter values. Allocation-failure
  testing disables backing resize/remap to stabilize arena allocation indices,
  matching the existing document failure-injection harness.
- Independent checks: MuPDF decoded all 24,000 expected bytes for reset-based
  LZW fixtures at both EarlyChange values; pypdf verified the EarlyChange 1 reset
  and saturation fixtures. Four source-filter versus native-embedded scenes were
  pixel-identical in MuPDF and passed strict pypdf parsing. These results do not
  imply broad malformed-file recovery or whole-library parity.
- Full regression after filter integration: npm test passed 27 Zig and 81 Node
  tests; zig build and Zig formatting checks passed. Native tests include the
  published LZW vector, packed padding/16-bit wrap and exhaustive allocation failure
  across chained decode stages and predictor reconstruction.
- Added custom-font native ownership/serialization: Type0 with TrueType or CFF
  descendants, descriptor metrics/flags/bounds, contiguous CID width sections,
  Identity-H/CIDToGIDMap and chunked UTF-16 ToUnicode maps (including ligatures and
  supplementary characters). Font data/metadata replacement and styled glyph-line
  drawing are allocation-atomic. Streams remain uncompressed for now.
- Added registerFontkit and custom embedFont options (subset/customName/features),
  provider layout/encoding/metric adapters and subset-stream serialization with
  retry after failure. Zig formats glyph codes and writes PDF bytes; no pdf-lib
  runtime fallback is used. Copy/page imports and explicit page embedding flush
  pending font subsets before snapshotting their resource graphs.
- Important evidence gap: npm registry access failed with EACCES while installing
  @pdf-lib/fontkit. No dependency was added or bypass attempted. Tests instead use
  a deterministic provider-contract fixture backed by actual renamed TTF/CFF data,
  FontTools subsets and HarfBuzz shape records. This proves the tested native wire
  contract, NOT actual fontkit runtime compatibility or full custom-font parity.
- Five custom-font Node tests compare that provider contract against upstream,
  including metrics, CID dictionaries, widths/program bytes, shape features,
  successive subset saves, copy/load ownership and failed-stream retry. Native
  suite now has 29 tests, including allocation failure through font register,
  replacement/draw/save/load and ligature/supplementary ToUnicode byte checks.
- Independently verified four full/subset TTF/CFF contract scenes: MuPDF native
  output is pixel-identical to its upstream counterpart; pypdf strict parsing and
  normalized ligature text extraction pass. The full TTF scene also extracts Greek
  and Cyrillic correctly. This is not evidence of broad Unicode shaping coverage.
  Required Ubuntu Font Licence and SIL OFL notices accompany the renamed fixtures.
- Full regression after custom-font infrastructure: npm test passed 29 Zig and
  86 Node tests; native build, Zig formatting and JavaScript syntax checks passed.
  Real fontkit's raw CID-CFF subset streams and broader complex-script shaping
  remain verification requirements, not covered by the contract fixtures.
- Fixed a reproduced subset race: simultaneous embed calls previously serialized
  twice, and edits while a stream was pending could be marked clean with stale
  glyph metadata. Embeds now share the pending write and repeat snapshots until
  the glyph revision is current. Deterministically gated provider-stream tests
  cover both duplicate calls and glyph additions during encoding.
- Moved the native Flate encoder into the shared filter module and applied it to
  custom font programs, ToUnicode CMaps and embedded Form contents. Image encoding
  uses the same implementation. Decoded bytes stay equal to upstream contract
  fixtures, and existing allocation-failure tests traverse compression cleanup.
  Earlier uncompressed-font/Form notes are superseded by this implementation.
- Added standard-font customName handling through distinct, collision-free named
  Type1 resources while retaining the selected standard encoding/layout/metrics.
  Alias handles use a separate native namespace from custom font handles. Tests
  compare all 14 font aliases with upstream and exercise coexistence, ownership,
  copy/load resource isolation and allocator failure. Public refs/context APIs
  are still pending; alias support does not imply those APIs are complete.
- Added native Unicode-map coverage for 205 glyphs split into 100/100/5-entry
  bfchar sections. Existing ligature/supplementary checks now inspect decoded
  compressed maps rather than matching raw serialized PDF bytes.
- Regression after font hardening: npm test passed all 31 Zig and 91 Node tests;
  zig build, Zig formatting and JavaScript syntax checks passed. Independent MuPDF
  comparisons covered seven pages across the alias, embedded-page and full/subset
  TTF/CFF contract fixtures: every pixel matched upstream. Strict pypdf parsing and
  expected Latin/ligature extraction also passed after compression.
- Added an initial native AcroForm graph layer: bounded hierarchy/parent traversal,
  qualified-name decoding, inherited FT/Ff/V resolution and classification of text,
  checkbox, radio, dropdown/list, button and signature fields. Unknown field types
  are ignored by the high-level list like upstream; unknown dictionary data survives.
- Added PDFForm/typed field facades, common flags, Unicode text set/clear, UTF-16
  max-length checks, alignment/text flags, checkbox V/AS updates and read-only
  choice/radio option/selection getters. Nonstandard on-names, multiple widgets and
  merged field/widget dictionaries are covered. Inherited values reappear when a
  leaf value is cleared, matching upstream. Appearance dirty behavior is compared
  per flag rather than assuming all flags change visuals.
- Form mutations stage immutable snapshot batches before committing, retain input
  ownership and preserve source appearances. Empty new-document forms persist via
  a catalog Root overlay; explicit getForm access removes XFA like upstream, while
  ordinary load/save retains it. Cycle checks reject cyclic Kids/Parent graphs.
- This is NOT full form support: field/widget creation, choice/radio setters,
  appearance generation/providers, remove/flatten and public field refs/AcroField
  graphs are still pending. Edits with widgets currently require explicit
  save({ updateFieldAppearances: false }); that keeps old text appearances while
  native checkbox AS selection changes. Default save rejects stale/missing
  appearances instead of silently claiming regeneration. No-widget fields need no
  visual generation. Unsupported errors do not count toward the remaining gates.
- Seven focused Node tests compare this existing-field path with upstream. Native
  allocation-failure coverage exercises traversal, text/max-length/check edits and
  save/reload, including UTF-16 supplementary characters and rollback. Independent
  MuPDF comparison of the two-page form scene and one-page merged-widget scene
  produced zero pixel difference; strict pypdf verified Unicode V and checkbox V.
- Current form graph reads/edits rebuild snapshot maps and facade getters rescan
  fields; larger-form memory/performance optimization remains pending. The native
  batches retain borrowed immutable graph data until document destruction.
- Full regression after initial AcroForm integration: npm test passed 32 Zig and
  98 Node tests; zig build, Zig formatting and JavaScript syntax checks passed.
- Added native hierarchical field creation exposed by all six public create
  methods (text/checkbox/radio/dropdown/option list/button). Parent reuse, Unicode
  partial names, initial field flags and duplicate/prefix/empty-part conflicts are
  compared with upstream. Creation batches commit only after complete validation.
- Added checkbox widget attachment with native Rect/MK/BS/DA/P/flags and normal/down
  on/off Form streams. Geometry, tick paths, RGB/gray/CMYK, missing/default colors,
  border defaults (including explicit undefined), rotations and hidden flags match
  the tested upstream cases. Default regeneration repairs missing appearances,
  preserves nonstandard on-names and shared indirect AP references. Custom provider
  callbacks are not implemented and do not count as covered.
- Corrected checkbox appearance-dirty handling after inspecting the actual source:
  its needsAppearancesUpdate ignores the dirty bit when state maps are valid.
  Native check/uncheck can therefore save normally without needless regeneration;
  the earlier blanket updateFieldAppearances:false requirement is superseded for
  checkboxes, not for dirty text/choice/radio/button appearances.
- Widget insertion/regeneration materializes earlier annotation-scale events before
  committing new page Annots. This preserves event ordering and shared references;
  a late widget is not retroactively scaled. Native allocation-failure injection
  verifies field/page refs, Annots and pending scale events stay unchanged on failure.
- Merged checkbox expansion normalizes old annotations into separate widget refs.
  A pinned upstream regression demonstrates its self-Kids expansion causes a stack
  overflow in getFields; native output avoids that cycle and preserves both widget
  appearances/pages. The resulting scene matches a valid two-widget upstream model.
- Compression workspace allocations now use the document's backing allocator,
  rather than being retained inside persistent snapshot arenas. The change applies
  to checkbox/font/Form compression and preserves bytes/ownership/error cleanup.
  A retained-allocation test caps one widget's additional live allocations below
  256 KiB, excluding temporary compressor storage.
- Ten focused creation/checkbox tests pass. Independent MuPDF comparisons of
  checkbox-create/down/scaled/expanded scenes are pixel-identical, with strict
  pypdf parsing and field/widget-count checks. Required pdf-lib adaptation license
  notice is retained in THIRD_PARTY_NOTICES.md.
- Full regression after field/checkbox creation: npm test passed 34 Zig and 108
  Node tests; native build, Zig formatting and JavaScript syntax checks passed.
  Four checkbox scenes were re-rendered and strictly parsed after the final run.
- Next work remains non-checkbox widgets/appearances and form lifecycle, plus real-fontkit
  validation, plus all remaining full-scope/API/runtime gates. The full rewrite is
  unfinished; the goal has not been reduced to these existing-field operations.
- Added text widget attachment, font-size editing and default appearance generation
  for single-line, multiline and combed text. Layout delegates metrics/encoding to
  native standard fonts or the registered provider; native streams carry clipping,
  colors, rotation, font resources and updated field/widget DA entries. Normal-only
  regeneration retains unknown AP keys and shared indirect AP references.
- Custom fonts now reserve a stable Type0 reference at embedding time, filled on
  save rather than emitting a new root each time. Appearance layout runs before
  subset flushing so newly encoded glyphs are included. A resource-name ownership
  regression found by differential tests is fixed by copying the retained name.
- Six text-specific Node tests compare all standard fonts, aliases, layout modes,
  autosizing/fixed sizes, whitespace, local DA overrides, pending scale ordering,
  shared AP, encoding failure rollback and full/subset TTF/CFF provider contracts.
  Five text scenes render pixel-identically in independent MuPDF comparisons and
  parse strictly with pypdf. Actual fontkit runtime validation is still pending.
- Text widget allocation-failure injection checks preflight/insertion/regeneration,
  font-size edits, save/reload and unchanged page/field refs and scale events on
  failure. Radio/choice/button widgets, providers and form lifecycle remain next;
  these text additions do not complete the full rewrite.
- Full regression after text appearances: npm test passed 35 Zig and 114 Node
  tests, including rebuilding the native addon. Remaining full-scope gates stay
  open; provider-contract font fixtures do not prove actual fontkit integration.
- Added dropdown/option-list option replacement/appending, select/merge/clear,
  multiselect/sort/commit flags and dropdown editing/spell-check flags. Native
  option normalization preserves loaded export/display pairs, one-item arrays and
  singleton string Opt entries. V/I generation retains duplicate selections and
  matches the upstream lexical (rather than numeric) index sort.
- Added choice widgets and default appearance generation through the textual
  widget pipeline, including local DA precedence, font-size edits, sorted/wrapped
  option lists and blue selection highlights. Annotation-scale staging, native
  font references and post-layout subset flushing remain shared with text fields.
- Six differential choice tests cover graph edits/flags, Unicode labels, duplicate
  and merged values, validation rollback, loaded DA/missing AP repair, scale order,
  rotations/colors, wrapping/highlights and full/subset TTF/CFF provider contracts.
  Native allocation-failure injection covers option edits, merging/clearing,
  highlighted appearance generation, font-size changes and save/reload.
- Radio/button widgets and appearances, custom providers, radio selection and form
  lifecycle remain unfinished, along with actual fontkit, public API/declarations,
  browser/native platform and all other outstanding full-scope gates.
- Full regression after choice fields: npm test passed 36 Zig and 120 Node tests;
  native build, formatting and JavaScript syntax checks passed. Six choice scenes
  (created/loaded plus full/subset TTF/CFF contracts) render pixel-identically in
  MuPDF at 2x scale and pass strict pypdf parsing. This does not complete the goal.
- Added radio select/clear and off-toggle/mutual-exclusion flags, native widget
  attachment and export-value normalization. Duplicate labels and repeated unison
  index reuse match actual upstream behavior, including the third-duplicate case.
  Loaded singleton/array Opt handling, raw named states and selected-value fallback
  now follow radio-specific semantics rather than choice-field label parsing.
- Added native circular radio normal/down on/off appearances with border/dot
  colors, rectangular bounds, rotation and widget/field DA precedence. Regeneration
  preserves shared indirect AP dictionaries and skips widgets lacking on-state maps,
  as upstream does. Missing on-state maps are not falsely claimed as repaired.
- Six radio-specific Node tests cover Unicode/duplicate exports, flags, selection,
  validation rollback, geometry/styles, named states without Opt, shared AP, skipped
  on-state maps and merged-widget expansion without self-referential Kids. Native
  allocation-failure injection covers export normalization, insertion, select/clear,
  regeneration, annotation-scale rollback and save/reload.
- Three radio scenes (normal/down/expanded) render pixel-identically in independent
  MuPDF comparisons at 2x scale and parse strictly with pypdf. Button widgets,
  custom providers, form lifecycle and all other full-scope gates remain open.
- Full regression after radio groups: npm test passed 37 Zig and 126 Node tests,
  including rebuilding the native addon. The full rewrite remains unfinished.
- Added push-button widget attachment, UTF-16 captions, font-size editing and
  normal/down default appearances. Caption layouts retain separate positions and
  share the minimum computed font size, matching actual upstream behavior. Local
  DA overrides, field-size propagation, scale ordering and shared AP dictionaries
  use the same transactional pipeline as other textual widgets.
- Button updates intentionally retain dirty state after a font-size edit, including
  buttons without widgets; setImage clears it as upstream does. Eight focused Node
  tests compare defaults/styles/rotations, loaded down captions, all standard-font
  aliases, full/subset TTF/CFF provider contracts, validation and dirty behavior.
- Added native button/text image appearances and public ImageAlignment. Buttons
  default to centered images; text fields use their existing text alignment.
  Image embedding now reserves stable native references before appearance creation,
  filled during save. PNG alpha and JPEG bytes survive loaded fields and page copy.
- Independent rendering exposed two test/implementation defects: down-state button
  fixtures inserted direct streams into compressed dictionaries (now retain their
  indirect refs), and text-image placement incorrectly defaulted to centered rather
  than using the field alignment (now fixed and checked for all three alignments).
- Native exhaustive allocation-failure injection covers button preflight/captions,
  normal/down generation, font-size edits, image reference reservation, image AP,
  pending-scale rollback and save/reload. Full regression passes 38 Zig and 134 Node
  tests. Nine button/image scenes render pixel-identically in MuPDF at 2x scale and
  pass strict pypdf parsing. Actual fontkit validation, custom providers, form
  lifecycle, public low-level APIs/types, runtime/platform coverage and remaining
  full-scope gates are still unfinished; this does not complete the goal.
- Added native removeField and flatten lifecycle operations. Parent-tree pruning
  preserves indirect Fields/Kids aliases; deleted field/widget objects are recorded
  as import-batch tombstones so later snapshots cannot resurrect source objects.
  Direct AcroForm preservation was corrected in the ensure/delete-XFA path after
  a lifecycle regression exposed unintended conversion to an indirect dictionary.
- Flattening selects existing normal state streams from field values, locates
  pages by P or annotation fallback, stages collision-free page XObjects and appends
  drawing operators in call order. Existing Form BBox/Matrix/resources, images,
  custom fonts, links and unsupported field kinds are preserved. Default appearance
  regeneration occurs before the native transaction; explicit false/empty options
  retain existing appearances as upstream does.
- Confirmed an upstream 1.17.1 removal defect: it attempts to unlink appearance
  refs rather than widget refs, then deletes widget objects, leaving dangling page
  Annots. Native cleanup removes the actual widget refs, including merged widgets.
  This is an explicit safety divergence, not a claim of byte-for-byte bug parity.
  Render oracles remove only upstream's dangling annotation refs before comparison.
- Nine focused Node lifecycle tests cover all recognized kinds (including signature
  appearances), pruning/recreation, stale handles, multi-page and repeated flatten,
  normal-state selection, resource collisions, missing-P lookup, explicit stale AP,
  full/subset TTF/CFF contracts, image flatten/copy, direct AcroForm and indirect
  Fields/Kids/Annots aliases. Native exhaustive allocation-failure injection checks
  deletion, multi-page painting, pending scales and page resources/content commit
  atomically, with save/reload and later-batch tombstone preservation.
- Custom providers, public references/context/AcroField APIs, actual fontkit
  validation, runtime/platform support and all other remaining full-scope gates
  are still open. These lifecycle operations do not complete the rewrite.
- Full regression after lifecycle integration: npm test passed 39 Zig and 143 Node
  tests; native build, formatting and JavaScript syntax checks passed. Twelve
  flatten scenes (fourteen pages) are pixel-identical to the explicitly cleaned
  upstream oracle in MuPDF at 2x scale and pass strict pypdf parsing with no remaining
  widget annotations. Unsupported private fields remain intact as expected.
- Replaced the detached six-string metadata cache with staged native Info/catalog
  graph edits and lazy reads. Existing indirect Info references and aliases,
  direct dictionaries and unknown values are retained; wrong field types now fail
  in getters rather than being silently omitted during load. Missing/null/invalid
  Info containers are normalized lazily as upstream does, and save no longer
  creates or duplicates Info dictionaries unnecessarily.
- Added creation/modification date getters/setters and copy behavior, catalog Lang,
  and setTitle's showInWindowTitleBar option. Title-bar edits retain existing
  ViewerPreferences references/unknown keys. Full ViewerPreferences and low-level
  catalog/context APIs remain pending, not covered by this single title option.
- create/load now implement updateMetadata (default true), updating Producer and
  ModDate while supplying missing Creator/CreationDate. Explicit false preserves
  source metadata without automatic updates. Constructor-time updates do not run
  again on save. The default producer metadata matches upstream for compatibility;
  no upstream rendering/runtime fallback is involved.
- Date parsing now uses upstream's ISO construction semantics rather than numeric
  calendar normalization, including early years, partial dates, timezone offsets,
  invalid calendar values and invalid Date setter behavior. Literal/hex PDF string
  representation remains canonicalized by the native object writer; decoded
  metadata and API values are compared, not lexical string-object identity.
- Eight differential Node tests cover metadata/dates, null/wrong types, lazy Info
  creation, defaults under a fixed clock, direct/indirect graph aliases, copy,
  language and preferences. Native exhaustive allocation injection covers staged
  metadata reads/writes, input ownership, dates, language/title preferences and
  save/reload with unrelated form fields retained.
- Full regression passes 40 Zig and 151 Node tests. Independent strict pypdf
  checks confirm Unicode metadata, creation/modification UTC dates, language and
  title-bar flags. Custom providers, attachments/remaining catalog features, full
  public object APIs/types, actual fontkit and runtime/platform gates remain open;
  the full rewrite goal is still unfinished.
- Added native compressed attachment streams, Filespec dictionaries, Unicode names,
  legacy filenames, MIME names, descriptions/dates and associated-file AF arrays.
  Public attach/addJavaScript/AFRelationship now support the high-level workflows;
  the enum retains the pinned upstream FormData/EncryptedPayload alias.
- Files and named JavaScript actions embed during flush/save, in upstream's files-
  then-scripts order. Pending byte views/options/dates remain live until flush;
  committed payloads are owned by the native snapshot arena. Each insertion commits
  atomically, while completed earlier assets stay committed on a later failure.
  Retry/overlap guards prevent duplicate native insertions.
- Existing Names dictionaries, EmbeddedFiles/JavaScript arrays and AF arrays retain
  indirect aliases, unrelated categories and associated files not listed in the
  name tree. Source insertion order and duplicate labels are retained. General
  name-tree maintenance, hierarchical-tree behavior and public embedder/ref/context
  interfaces still require coverage; no full low-level parity is claimed here.
- copyPages now flushes the source's pending fonts/pages/files/scripts, matching
  upstream's flush boundary. Catalog attachments/scripts remain source-owned and
  are not copied with pages. Script bodies are encoded as document actions only;
  implementation and validation never execute the embedded JavaScript.
- Eight differential/transaction/concurrency tests cover input formats, Unicode,
  options/AF enums, MIME escaping, deferred mutations, loaded aliases/private AF,
  errors/retry and copy boundaries. Native exhaustive allocation injection checks
  file/script ownership, atomic stream/catalog insertion and save/reload alongside
  unrelated form fields. Independent strict pypdf extraction compares thirteen
  attachments and three scripts from native/upstream output.
- Full regression passes 41 Zig and 159 Node tests. Custom appearance providers,
  full viewer/catalog/object APIs and types, actual fontkit validation, browser/
  platform support and all remaining full-scope gates stay open.

## Viewer preferences typed catalog surface

- Added native staged graph reads/writes and catalog get/get-or-create wrappers
  for all thirteen typed viewer preferences: seven boolean flags, four named
  options, copy count and print range. Enum exports match upstream. Defaults,
  unknown names, wrong primitive types, direct/indirect/null/missing dictionaries,
  private keys and shared indirect aliases are covered against pdf-lib 1.17.1.
- Six differential tests cover every typed setter, source-style range ordering
  and numeric indices, indirect range elements, large copy counts, title-option
  interoperability, validation and malformed-input failure without graph mutation.
  Exhaustive native allocation-failure injection covers creation, idempotent
  ensure, input ownership, transactional edits, reads and save/reload.
- This is not the full PDFCatalog/PDFDict or ViewerPreferences object interface:
  raw accessors, dict/context/factories and inherited low-level methods remain
  required. Boolean setters currently enforce their declared boolean contract;
  source untyped context conversions and nonfinite range inputs remain unported.
  Full-scope completion gates above remain open.
- Validation: zig build test passes 42 tests; zig build succeeds; full Node
  regression passes 165 tests. Syntax and Zig formatting checks pass. Independent
  strict pypdf parsing verifies all thirteen saved preference entries against
  explicit expected values and upstream output.

## Primitive object exports and real field references

- Added PDFBool singletons, PDFNull, interned PDFRef, PDFInvalidObject and
  PrivateConstructorError exports. They preserve source cloning/interning,
  reference tags, raw input views, clone ownership and byte-copy behavior,
  including short target buffers. These wrappers do not substitute for the
  still-required native-connected public PDFContext/dictionary/array graph API.
- PDFField.ref now exposes its actual native object and generation numbers;
  repeated wrappers share the interned ref. Added form markFieldAsDirty,
  markFieldAsClean and fieldIsDirty plus field dirty helpers. Tests verify the
  appearance update/save path and loaded nonzero-generation fields.
- Fixed PDFOperator size/copy and page pushOperators to serialize raw PDFObject
  bytes instead of relying on toString (which is diagnostic for invalid objects).
  Differential stream checks preserve binary data and clone ownership.
- Native canonical-token tests exposed a parser bug: reference zero was parsed
  as an integer. Lookahead now recognizes zero-number references too. Document
  round-trip tests retain zero and maximum native object/generation references
  in otherwise unknown catalog keys without dereferencing them.
- Full low-level graph integration, missing exports/types and all remaining
  full-scope gates remain required; the full rewrite is not complete.
- Validation passes 43 Zig tests, native zig build and 172 Node tests, including
  seven new differential/integration tests. JS syntax and Zig formatting checks
  pass. Existing operator and form regressions remain green.

## Stable public resource references

- PDFPage, PDFFont, PDFImage and PDFEmbeddedPage now expose interned PDFRef
  objects identifying real native objects, not synthetic JS handle IDs. Native
  reservation is atomic and repeated queries return the same ref. Loaded pages
  preserve original object and generation numbers; copied pages use their own
  destination refs. Public page wrappers reserve a native ref when necessary.
- Every public standard-font embedding, including repeated/default-name calls,
  creates a distinct reserved font root like upstream. Save fills the reserved
  object rather than replacing its identity. Standard appearance streams reuse
  supplied font refs, matching the existing custom-font/image reference path.
  Native-only standard IDs also support explicit stable reference reservation.
- Image and embedded-page wrappers expose their already-reserved stream refs.
  Type0 roots remain stable through TTF/CFF subset updates, flushing, later
  resource additions and subsequent saves. This establishes resource identity
  prerequisites; it is not the still-required public PDFContext/graph bridge.
- Six differential/integration tests exercise all fourteen standard fonts,
  aliases/unused/repeated embeddings, shared appearance resources, alpha PNG and
  JPEG streams, Form XObjects, subset updates, page copies/reordering and loaded
  nonzero generations. Two existing invalid-layout tests now create their default
  font before taking byte-exact snapshots: first-time default font creation is
  itself a real resource allocation, not a page/field mutation to ignore.
- Exhaustive native allocation-failure tests verify page/font reservation,
  idempotence, rollback on failure, uniqueness and save/reload; existing alias
  allocation tests also cover reserved refs. Independent strict pypdf parsing
  checks saved page/PNG/JPEG refs against emitted manifests and verifies that
  page and button appearances reference the same PNG object.
- Validation: 44 Zig tests, zig build and 178 Node tests pass. Full low-level
  graph APIs/types, remaining exports and all full-scope completion gates remain
  open; the rewrite is not complete.

## Reproducible API backlog and annotation page search

- Added a development-only oracle audit for every installed pdf-lib 1.17.1
  runtime export, library-owned runtime static/prototype members, emitted class
  declaration members/overloads/visibility and all 65 local upstream test files.
  Generated artifacts carry declaration-tree and per-test content fingerprints;
  freshness checks and focused tests prevent silent inventory drift. No oracle
  dependency is added to the production runtime.
- Current baseline: 311 exports, 205 missing and 106 shape-present-unverified;
  2,114 per-export member rows, including 1,361 declared-public rows. Inherited
  members count on each exported surface. This is not a claim that 106 exports
  are compatible: behavior/options, type-only declarations, instance fields,
  individual upstream case mapping and platform gates still need evidence.
  All upstream test-file port statuses deliberately remain unreviewed.
- Seven audit tests cover the declaration scanner, overloads/visibility, inherited
  statics, missing/value/shape distinctions, safe getter/constructor reflection,
  built-in boundaries, oracle export completeness and reproducible artifacts.
- The audit identified the missing public findPageForAnnotationRef method. Added
  native membership search and wrapper return identity, reading direct/indirect
  Annots and unsaved form overrides without graph writes. Matching uses raw refs,
  not P pointers or annotation dereferencing; dangling referenced annotations can
  still match, but dangling Annots arrays are skipped like upstream.
- Four search tests and native exhaustive allocation injection cover ref zero,
  nonzero generations, order, copies, pending removal/flattening, malformed/null/
  dangling arrays, no-write failures and read lifetime. An observed source cache
  discrepancy is explicitly recorded: upstream getPages can retain removed pages
  until invalidation; native uses active pages. Exact stale-cache parity remains
  unresolved, alongside prior documented lifecycle safety differences.
- Audit priorities remain the native-connected PDFContext/PDFDict/PDFArray and
  page-leaf graph interface (also needed for raw catalog/appearance providers),
  missing lower-level utilities/embedders/errors, public types and all existing
  runtime/platform gates. Implemented high-level behavior does not substitute
  for missing exported lower-level APIs.
- Validation: 45 Zig tests, zig build, 189 Node tests and api:check pass. JS syntax
  and Zig formatting checks pass. The full rewrite remains incomplete.

## Public text layout and UTF16 text utilities

- Added layoutSinglelineText, layoutMultilineText and layoutCombedText, including
  complete TextPosition records, original encoded PDFHexString objects, bounds
  expansion/overflow, auto-sizing limits, alignment, wrapping and combed cells.
  CombedTextLayoutError exposes the source error type/message and UTF16 length
  check. The previous private appearance adapter now delegates to these public
  implementations, retaining native stream output and native/provider font
  measurement/encoding rather than duplicating layout rules.
- Added cleanText, lineSplit, mergeLines, charAtIndex, charSplit, newlineChars,
  escapedNewlineChars and isNewlineChar. A native UTF16 cleanup implementation
  preserves unpaired surrogate units as source normalization does; this avoids
  replacing them during an unnecessary UTF8 round-trip. Native exhaustive
  allocation injection checks cleanup ownership, expansion/removal and empty
  input. Font encoding may still reject characters it does not support.
- Seven differential tests cover all fourteen standard fonts, all five upstream
  layout.spec.ts scenarios over font sizes 4 through 500, multiline whitespace/
  overflow, complete cell metadata, long/raw-surrogate strings, index semantics,
  callback order, encoded-object identity, error propagation and callback-mutated
  bounds. TTF/CFF full/subset contract providers remain flushable after layouts;
  this is not a substitute for the still-unverified actual fontkit package.
- Runtime inventory is regenerated: 193 missing and 118 shape-present-unverified
  exports out of 311. Behavior/type/case mapping and all existing full-scope gates
  remain open; these exports are not declared fully compatible by shape checks.
- Validation: 46 Zig tests, zig build, 196 Node tests, api:check and syntax/format
  checks pass. Independent strict pypdf checks compare canonical field values
  and nonempty widget appearance streams. MuPDF 144-dpi rendering of the latest
  regression outputs is pixel-identical to upstream for five text appearance
  scenes/pages, including all four TTF/CFF full/subset fixtures; the representative
  inspected preview remains byte-identical after regeneration. This is fixture
  evidence, not full rendering/API/runtime parity.

## Array/dictionary object foundation

- Added standalone PDFArray and PDFDict with all source-declared methods: ordered
  mutation, identity-based index/key behavior, snapshots, shallow clones across
  supplied contexts, typed lookup delegation/null filtering, rectangles,
  alternating numeric scaling and unique keys via context suffix generation.
  Map input aliasing, reference replacement without mutating shared numbers and
  cyclic shallow clone identity are retained.
- These are object wrappers, not the missing native-connected PDFContext or live
  document graph handles. Context-dependent tests use explicit supplied context
  fixtures to verify delegation; they do not count as implementation or validation
  of PDFContext.create/document.context. Native bridge work remains required and
  PDFCatalog still lacks its full inherited/live dictionary interface.
- Native UTF16 container formatting preserves source whitespace and raw surrogate
  code units. Byte-copy paths delegate to child objects rather than diagnostic
  strings, including nested raw/invalid objects. Exhaustive native allocation
  injection covers formatter ownership and failure cleanup. Real marked-content
  dictionaries and adjusted-text arrays serialize through native page operators
  and survive save/load with upstream-identical decoded content streams.
- Added MethodNotImplementedError and PDFArrayIsNotRectangleError. Base PDFObject
  now throws the source abstract-method errors; scalar wrappers implement their
  own size/copy methods, correcting short-buffer and raw UTF16 low-byte behavior.
  Tests explicitly record npm pdf-lib's ES5 Error prototype quirk: source error
  instances are ordinary Error objects while native keeps subclass prototypes.
  Exact prototype parity remains unresolved, not silently counted as equivalent.
- Eight differential/delegation/integration tests cover mutations, ownership,
  identity, rectangles, null behavior, scaling, key collisions, serialization,
  large strings, partial targets, abstract errors and real operator insertion.
  Runtime audit now records 189 missing and 122 shape-present-unverified exports
  out of 311; no behavior/type/platform completion is inferred from these counts.
- Validation: 47 Zig tests, zig build, 204 Node tests, api:check and syntax/format
  checks pass. Strict independent pypdf parsing verifies BDC dictionary properties,
  TJ array operands and extracted text. MuPDF 144-dpi pixels match upstream, and
  the inspected preview remains byte-identical after the final regression run.
  The native-connected graph, strict exception prototype behavior, public types
  and all other full-scope completion gates remain open.

## Initial native-connected context lifecycle

- Added PDFContext.create and document.context with context-owned object refs,
  assign/register/delete, identity lookup/getObjectRef, one-hop typed lookup and
  lookupMaybe/null handling, literal-to-object conversion, seeded suffix/RNG
  behavior and standalone enumeration. Existing collection methods now work with
  an actual standalone native context rather than only explicit test delegates.
  UnexpectedObjectTypeError preserves source messages (the previously recorded
  npm Error prototype discrepancy still applies).
- Reference reservation now shares the native allocator with pages/fonts/images/
  forms without registering a fake null object for nextRef. Save-time synchronization
  retains live user objects/aliases, detects serialized changes, stages deletes
  and submits one atomic native batch. Unchanged independent bodies are not reinserted.
  Unchanged streams are reparsed alongside changed batches, using a native stream
  trait rather than textual guessing, so indirect length changes cannot leave
  cached stream boundaries stale.
  Source-style numeric serialization order and serialization-time deletes are
  covered. This bridge sync runs before native save, not during public flush.
- Native batch parsing owns all input bytes, handles ordinary PDF objects and
  streams with direct/forward indirect lengths, retains generations and applies
  tombstones transactionally. Pending streams respect last effective edits and
  ignore generation-mismatched deletions. Exhaustive allocation failure injection
  covers reservation, staged parsing, input ownership, updates/deletes and reload.
- Integer PDF number syntax beyond i64 now falls back to a finite f64 rather than
  rejecting valid serialized JS numbers. Numeric/ref grammar and nonfinite-input
  bounds remain enforced; tests cover large signed values through Number.MAX_VALUE.
  A diagnostic found npm's Number.MIN_VALUE formatter emits an Infinity suffix and
  reloads as zero, unlike native's valid subnormal output. Strict formatter-edge
  parity remains unresolved; it is not counted as matched by these large-number
  tests.
- Ten differential/backend/integration tests cover standalone lifecycle/literals,
  real collection lookup/keys, type errors, mutable shared document objects,
  native allocation collisions, delete/reassign, parse-error rollback/retry,
  serialization callbacks/order, binary forward-length streams, large numbers
  stream length dependency changes and explicit rejection of unsupported old graph
  access. The upstream parser uses an endstream fallback instead of resolving
  indirect Length; its newline trimming differs from native's declared-length
  handling. Independent pypdf checks verify both emitted files' declared payloads;
  the oracle-parser discrepancy is recorded, not falsely labeled matched.
- Scope remains incomplete: the bridge cannot read or mutate pre-existing/loaded
  native objects or expose complete document enumeration/counters, header/trailer,
  live catalog/page/array/dictionary views, stream/writer helpers or writable
  largestObjectNumber. Build-only auxiliary objects still need persistent context
  materialization/identity. Standalone counter reads work; refs remain u32/u16 and
  multiple active generations cannot be saved. Unsupported old graph operations
  throw instead of manufacturing detached copies. These limitations still need
  implementation; they do not replace the original full graph requirement.
- Runtime inventory is regenerated: 187 missing and 124 shape-present-unverified
  exports out of 311. Full graph/types, actual fontkit, platform/runtime and all
  other original completion gates remain open.
- Validation: 49 Zig tests, zig build, 214 Node tests, api:check and syntax/format
  checks pass. Independent strict pypdf checks verify latest shared object values,
  nested mutations, page references, unregistered holes, binary stream bytes,
  generations and changing indirect lengths in both native/upstream output. The
  initial lifecycle bridge is progress, not completion of the full context API.

## Native scalar graph lookup and string fidelity

- Existing native/loaded scalar references now expose boolean, null, number,
  name, reference and literal/hex string objects through one-hop typed lookup.
  Repeated reads retain JS identity while native replacements refresh the cache.
  Generation mismatches remain missing, reference bodies are not recursively
  dereferenced, and managed build-only placeholders are not exposed as PDFNull.
  Literal hash bytes in decoded names are protected against double unescaping.
- Parser-side string metadata retains literal/hex kind and raw payload, including
  empty strings with distinct storage identities. Snapshot writers and page
  copiers preserve these lexemes through classic/object-stream input, save/reload
  and donor disposal. Untracked native byte strings still serialize as hex.
  Metadata storage follows source/import arena lifetimes; stored import batches
  do not retain callbacks into movable document structs. Allocation failure
  injection covers tracked parsing/writing and scalar bridge reads/reload.
- PDFHexString now follows source pairwise decoding rather than stripping spaces
  or rejecting invalid wrapper payloads. This does not relax native PDF syntax
  validation. Preserving backslash-CRLF lexemes exposes an upstream wrapper quirk:
  its decoded bytes retain LF, whereas native parsing removes the continuation.
  The rewrite regression now compares original/rewritten raw literal payloads
  and source wrapper bytes; native decoded values are checked separately in Zig
  and with independent strict pypdf parsing, not inferred from the oracle bug.
- Four new differential/integration tests cover scalar classes, raw lexemes,
  empty strings, Latin1, nonzero generations, typed/null/missing lookup, cached
  identity/replacement, page copying and hex wrapper edge cases. Full regression:
  50 Zig tests, zig build, 218 Node tests, api:check and syntax/format checks pass.
  Strict pypdf checks of both classic and object-stream native outputs verify
  decoded continuation/hex/Latin1 bytes, empty strings, page dictionary values
  and the exact literal/hex payloads in emitted bytes.
- This is not full graph parity: compound graph lookup/views, existing-object
  mutation/deletion, complete enumeration/counters/header/trailer and stream
  helpers remain open. getObjectRef only discovers previously read native
  scalars; complete discovery and shared-singleton ordering are not implemented.
  Runtime inventory remains 187 missing and 124 shape-present-unverified exports
  out of 311. Full object model, types, real fontkit and platform/runtime gates
  remain required; scalar coverage does not close the original scope.

## Save-time edits of existing scalar references

- Loaded/native scalar refs can now be adopted by context.assign or removed by
  context.delete, without requiring prior lookup. Replacements preserve the
  original reference and supplied JS identity; replacing a scalar with an owned
  array/dictionary retains live nested mutations across later saves.
- Persistent native references are tracked independently from serialized-body
  caches. Deleting an adopted replacement before its first flush therefore emits
  a tombstone rather than leaving the source object alive. Delete/reassign cancels
  pending deletion; repeated deletes return false; revival after a committed delete
  is saved normally. Borrowed identity caches are invalidated on adoption/removal.
  Generation conflicts and pre-existing compound edits remain explicitly blocked.
- Three new tests compare classic/object-stream inputs against upstream across
  replacement/deletion/revival, null and nonzero generations, indirect page links,
  one-hop aliases, mutable collection replacement and repeated saves. Invalid
  replacement parsing is tested with another pending deletion: native bytes stay
  unchanged on failure and both edits survive retry. Native allocation injection
  now also replaces/deletes loaded scalar objects and verifies their saved reload.
- Full regression: 50 Zig tests, zig build, 221 Node tests, api:check and JS/Zig
  syntax/format checks pass. Independent strict pypdf parsing verifies native and
  upstream outputs for both source formats: replacement values, page links,
  revived strings, raw literal payloads and removed xref entries/generations.
- Remaining integration work is explicit: context lookup observes staged edits
  immediately, but native high-level readers do not see them until save-time
  synchronization. This is not a shared live graph yet. Full compound graph
  views/mutation, discovery/ordering, counters/header/trailer, stream helpers,
  types, real fontkit and all platform/runtime gates remain required. Export
  inventory remains 187 missing and 124 shape-present-unverified out of 311.

## Loaded ordinary collection graph bridge

- Added a native typed preorder descriptor bridge for ordinary loaded arrays and
  dictionaries, with nested scalar classes, raw name bytes, literal/hex lexemes,
  empty containers and indirect refs. Reference values remain one-hop; cyclic
  indirect links do not trigger recursive graph hydration. Descriptor construction
  enforces the parser nesting bound, owns returned bytes and releases partially
  allocated nodes on failure, including without an arena allocator.
- Context lookup caches hydrated root identity. Serialized baselines detect nested
  mutations (also direct public array/map changes); changed borrowed roots become
  owned live objects and enter the atomic batch automatically before save. Existing
  ordinary collection refs support assign/delete/revival without prior lookup.
  Unchanged borrowed roots refresh after native replacement instead of replaying
  stale serialized bodies. Mutation detection is serialization-based; performance
  and custom serializer side-effect equivalence still need full-scope validation.
- copyPages and embedPages now synchronize pending source context edits before
  native graph copying/embedding. A differential test modifies one source root,
  copies it, modifies it again, then embeds it without a source save: the copied
  graph retains the earlier value while embedded resources retain the later one.
- Seven new tests cover nested types/empty containers/nulls/hash names, self refs,
  stable root/child identity, unrelated metadata edits, repeated save mutations,
  assign/delete/revival, parse failure rollback/retry, native replacement, copy and
  embed boundaries, and explicit unsupported managed structures/streams. Native
  allocation injection covers descriptor data, loaded nested traversal and
  partial construction cleanup using a directly owned allocator.
- Validation: 51 Zig tests, zig build, 228 Node tests, api:check and JS/Zig
  syntax/format checks pass. Strict independent pypdf checks of classic and
  object-stream inputs' native/upstream outputs verify nested values/mutations,
  indirect aliases and resource/page links, empty containers, raw names/literal
  payloads and preservation of unrelated metadata.
- Full shared graph parity remains open: native high-level readers/mutators and
  retained JS children do not yet have complete bidirectional coherence with
  staged context edits. Managed page/page-tree/catalog dictionaries (including
  nested typed structures), native streams and build-only objects remain blocked
  rather than exposed as generic detached copies. Full discovery/ordering,
  enumeration/counters, header/trailer, streams/writers, types, actual fontkit and
  platform/runtime gates remain required. Inventory stays at 187 missing and 124
  shape-present-unverified exports out of 311; no completion is inferred.

## Public raw streams and native flate helpers

- Exported PDFStream/PDFRawStream with source-style abstract errors, dictionary
  and byte access, Length updates, serialization/partial-target writes, shallow
  dictionary cloning and byte-view behavior. Uint8Array clones copy bytes, while
  supplied Node Buffer clones follow Buffer.slice sharing just as upstream does.
  Public context.stream preserves input views and low UTF16 bytes; flateStream
  invokes the existing native Zig compressor and overrides Filter to FlateDecode.
  No production pdf-lib/pako fallback is used. Exact compressed-bitstream parity
  with pako is not established by successful decoding.
- Native descriptors now include raw stream contents plus their dictionary tree.
  Loaded stream lookup preserves indirect Length without eager updateDict side
  effects: borrowed baseline serialization uses a shallow dictionary clone.
  Dictionary/nested/payload mutations enter the atomic batch automatically;
  visited stream Length is updated at save. Existing raw streams support typed
  lookup, assign/delete/revival and source graph copying before save.
- Seven tests cover raw/abstract methods, offset/short writes, view/clone identity,
  UTF16/string/large payload helpers, native flate decoding, raw stream dictionary
  and byte edits, page content changes, indirect Length, repeated saves, unread
  deletion/revival/copying and failed-batch rollback/retry. Native allocator tests
  now cover stream descriptor payload/dictionary construction and independent
  compressor output/workspace failures and roundtrips, including empty/binary data.
- Validation: 52 Zig tests, zig build, 235 Node tests, api:check and JS/Zig
  syntax/format checks pass. Strict independent pypdf checks verify binary stream
  bytes, nested values, raw declared Length, page operators and registered native
  flate helper data in both source formats. MuPDF 144-dpi pixels match upstream
  for modified page content; the inspected native preview has the expected black
  rectangle, not the original empty page. pypdf strips Length during stream load,
  so declared lengths were checked from xref-located emitted object headers rather
  than falsely assuming that key remains exposed in its parsed stream dictionary.
- Inventory now records 185 missing and 126 shape-present-unverified exports out
  of 311. Full shared graph coherence, managed typed structures/materialization,
  content streams, public decoder/writer interfaces, discovery/enumeration/counters,
  header/trailer, types, real fontkit and browser/native platform gates remain
  required. Raw stream support does not close the complete stream or graph scope.

## Public content streams and context form helpers

- Exported Cache, PDFFlateStream and PDFContentStream. Flate subclasses populate
  native-compressed byte caches lazily; content streams serialize actual operator
  bytes/newlines separately from diagnostic strings and clone operators into a
  fresh cache with a shallow dictionary clone and the requested context.
  Source cache semantics are preserved, including falsy repopulation and exception
  retry. PDFContentStream.push deliberately does not invalidate an already read
  byte cache, matching upstream; explicit contentsCache.invalidate refreshes it.
- Added context.contentStream/formXObject with source BBox/Matrix defaults,
  dictionary overrides and enforced XObject/Form types. Cached push/pop graphics
  state content refs use the shared native allocator and retain source helper
  behavior even when their referenced object has subsequently been deleted.
- Seven differential/integration tests cover cache lifetime/identity/errors,
  abstract and subclass stream methods, encoded/unencoded/empty streams, raw
  operator bytes versus diagnostics, offsets/short writes, clone ownership,
  operator append/cache invalidation, helper defaults/refs and serialization retry.
  Loaded pages use actual registered content streams, indirect Contents arrays,
  cached q/Q refs and form resource dictionaries across two saves. Explicit cache
  invalidation makes appended blue form operators visible after the first save.
- Validation: 52 Zig tests, zig build, 242 Node tests, api:check and JS/Zig
  syntax/format checks pass. Strict pypdf checks verify all three page streams
  (q, translated form invocation, Q), Form type/subtype/BBox/Matrix/resources and
  decoded updated operators for classic/object-stream source inputs. MuPDF
  144-dpi pixels match upstream, including the expected red/blue rectangles;
  the native preview was inspected. Independent checking caught a test fixture
  using singular PDFArray.push with two arguments; the fixture now adds both refs
  separately and asserts balanced q/Q streams instead of accepting a missing Q.
- Runtime inventory records 182 missing and 129 shape-present-unverified exports
  out of 311. Native compression bitstream identity, complete shared graph
  coherence, managed typed structures/materialization, public decoders/writers,
  discovery/enumeration/counters/header/trailer, types, actual fontkit and all
  browser/native platform gates remain required. No full-scope completion is
  inferred from these stream/helper tests.

## Incremental reader and native decoder foundations

- Added internal Stream/DecodeStream models for the actual upstream deep-module
  interfaces: input aliasing, byte/integer reads, cursor/reset/skip/peek, clamped
  views/copies, lazy subclass blocks, buffer growth, substreams and full decode.
  Source quirks are preserved rather than silently replaced by preferred reader
  semantics: raw no-length getBytes does not advance, EOF peek decrements the
  cursor, and start-zero substreams use the full backing buffer boundary.
- Added incremental ASCIIHex, ASCII85 and run-length reader adapters backed by
  new Zig block kernels. Hex nibble state spans 8000-byte source reads; ASCII85
  preserves tuple padding, marker consumption and 32-bit overflow; run-length
  readers preserve truncated literal padding and source block/capacity behavior.
  Lenient reader kernels are separate from the existing strict native PDF filters;
  original malformed-input rejection tests remain unchanged and passing.
- Nine differential/integration tests exercise operation traces and ownership,
  buffer capacity and subclass lifecycle, empty/end/partial/malformed blocks,
  8000-byte boundaries, native reader chaining and 120 deterministic byte samples
  for each decoder. Loaded raw stream tests resolve an indirect filter array and
  feed its payload through native readers without a production source fallback.
  Direct allocator failure injection covers every block kernel and invalid native
  header/state guards. A NAPI naming mismatch found by differential tests was
  corrected: first_digit is exposed as firstDigit in generated JS results.
- Validation: 53 Zig tests, zig build, 251 Node tests, api:check and JS/Zig
  syntax/format checks pass. Strict independent pypdf checks resolve/decode the
  saved native ASCIIHex/run-length chains from both source formats to ABCDDD.
  These fixtures test private stream bytes, not new visual page layout.
- This is a prerequisite implementation, not completion of decodePDFRawStream.
  Flate/LZW reader state, complete filter dispatch, public error/lazy-failure
  behavior and all original graph/type/runtime/platform gates remain open. The
  reader classes are deep upstream modules, not npm root exports, so no new root
  names or parity counts are manufactured for them. Inventory remains 182 missing
  and 129 shape-present-unverified exports out of 311. The full rewrite goal is
  unchanged.

## Incremental native LZW reader state

- Added a native allocation-free LZW dictionary step over separately owned JS
  typed-array buffers. It handles literals/dictionary expansion, KwKwK/future-code
  fallback, clear/end, bounded dictionary writes, Uint16 length wrapping and
  EarlyChange 0/1 width changes through 12 bits. JS retains exact source bit reads
  and 512-code block boundaries instead of replacing the reader with eager whole-
  stream decoding. Separate array buffers preserve source ownership; the adapter
  releases its retained buffer views after an explicit end code.
- Source malformed-stream semantics remain explicit: a truncated readBits returns
  null, marks eof, discards partial local bit state and can still emit zero literal
  codes for the remainder of that block. The existing strict PDF loader continues
  to reject truncated/invalid LZW data; it has not been weakened to match these
  deep-reader quirks. Invalid EarlyChange values outside 0/1 are rejected by the
  new reader rather than allowed to enter source's unsafe width behavior; exact
  malformed-parameter parity remains unverified for the future public dispatcher.
- Eight tests compare dictionary arrays/state, output bytes, block capacities,
  bit caches and source consumption for both EarlyChange modes. Cases include
  9-12 bit transitions, full dictionaries, 512-clear blocks, fallback/clear/end,
  truncated input, 80 deterministic malformed byte samples, cursor reset/peek,
  trailing bytes and ASCIIHex chaining. Native buffer/code/state guards are
  checked before mutation. Loaded raw streams resolve indirect DecodeParms and
  indirect EarlyChange numbers for classic and object-stream source inputs.
- Validation: 54 Zig tests, zig build, 259 Node tests, api:check and JS/Zig
  syntax/format checks pass. MuPDF independently decodes all four saved native
  LZW fixtures to the expected 1000 bytes. Strict pypdf parsing resolves their
  parameters and its decoder succeeds for EarlyChange 1, but fails for 0. Its
  installed LZWDecode.decode implementation was inspected and ignores decode_parms;
  this independent-decoder limitation is recorded instead of treating it as a
  native mismatch or claiming all pypdf decodes passed.
- This reader currently crosses NAPI per code; performance/large-stream behavior
  still needs the original benchmark/lifetime gate, not an implied speed claim.
  Flate incremental state, public decodePDFRawStream/filter dispatch/errors and
  all full graph/type/runtime/platform gates remain open. The LZW class is an
  internal deep-module interface, so root inventory remains 182 missing and 129
  shape-present-unverified exports out of 311. Full rewrite scope is unchanged.

## Flate reader and public raw-stream decoder dispatch

- Added incremental FlateStream with zlib header checks, stored/fixed/dynamic
  blocks, bit-cache/read-ahead and source-style lazy errors. Native Zig kernels
  build canonical reversed Huffman tables and expand overlapping back-references
  into caller buffers with checked bounds. Fixed tables are derived rather than
  copied as upstream's large static lookup arrays. Kernel allocation failures
  release tables; native guard tests reject invalid table/match bounds before
  modifying supplied buffers.
- Exported decodePDFRawStream and UnsupportedEncodingError. Dispatch handles all
  five upstream full filter names, single names/arrays, context refs and indirect
  LZW parameters; it returns the modeled full reader/cursor interface instead of
  a decode-only shim. Chaining, short parameter arrays, null/default behavior,
  unsupported names/abbreviations and source error messages are tested. Loaded
  payload/dictionary edits and staged indirect filter replacements are visible
  before save, then survive serialization/reload.
- Legacy public-reader behavior remains separate from strict native PDF decoding:
  Flate predictor parameters and Adler checksums are ignored as upstream does;
  malformed stored blocks retain source padding/empty-check behavior. Eager header
  failures and errors after BFINAL are reproduced rather than replaced by eager
  whole-stream inflation. Native PDF filter validation/predictors are unchanged.
  Nonstandard LZW EarlyChange values outside 0/1 still fail safely instead of
  following upstream's potentially unsafe width behavior; malformed-parameter
  parity and existing ES5 error-prototype discrepancies are not claimed resolved.
- Fourteen new tests cover header/error timing, stored/fixed/dynamic and large
  multiblock data, Huffman table layouts, buffer capacities, private kernel bounds,
  80 deterministic compressed-byte mutations, unfiltered view ownership, all five
  public filter names, chains, predictors, typed errors and loaded graph edits.
- Validation: 55 Zig tests, zig build, 273 Node tests, api:check and JS/Zig
  syntax/format checks pass. Independent MuPDF decoding verifies four saved native
  public-decoder fixtures from both source formats: Flate, ASCIIHex-to-Flate,
  LZW EarlyChange 0 and ASCII85. pypdf verifies Flate/chain/ASCII85; its previously
  inspected EarlyChange-0 limitation remains explicit rather than counted as a
  native failure or a successful independent pypdf decode. These are stream-data
  fixtures, not new visual layout claims.
- Inventory now records 180 missing and 131 shape-present-unverified exports out
  of 311. This adds the public dispatch path but does not prove exhaustive reader
  edge/error/type parity or performance. Full shared graph coherence, managed
  structures/materialization, writers, enumeration/counters/header/trailer, real
  fontkit, public types and browser/native platform gates remain required. The
  original rewrite objective remains unchanged and incomplete.

## Public document serialization structures and context headers

- Exported PDFHeader, PDFTrailer, PDFTrailerDict and PDFCrossRefSection. Native
  UTF16 formatters preserve binary comments, raw surrogate/code-unit values,
  zero-padded xref fields and trailer markers; JS adapters retain source object
  identity, constructor coercion and partial-target writes. Sparse chunks, free
  entries, duplicate/out-of-order insertion and source fixed-20-byte accounting
  for over-width fields are covered. The latter is a source class quirk, not a
  claim that over-width entries form valid classic PDF cross-reference tables.
- Added context.header for standalone/new/loaded contexts and empty standalone
  trailerInfo. Native parsing now retains owned original major/minor digit spans
  and rejects incomplete/non-numeric versions instead of validating only %PDF-.
  JS load uses source-style integer normalization to populate the header object.
  Header identity/mutation stays separate from save's fixed PDF 1.7 selection,
  matching upstream; no fake document trailer/root graph has been manufactured.
- Eight tests compare structure strings, raw bytes/ordinary-array UTF16 writes,
  offsets/short targets, large/surrogate text, live trailer dictionaries, sparse
  xref ranges, malformed-width accounting, dynamic coercion and context header
  lifecycle. Public structure classes assemble a byte-identical native/upstream
  PDF with sparse xref sections, a deleted entry, nonzero stream generation and
  metadata. Both document engines load it correctly; versions 1.4/2.0 and leading
  zero normalization plus save-version independence are verified.
- Validation: 57 Zig tests, zig build, 281 Node tests, api:check and JS/Zig
  syntax/format checks pass. Independent strict pypdf checks verify the assembled
  PDF's 1.4 header, metadata/page, startxref target, sparse/free entries, actual
  object offsets, generation and stream bytes. MuPDF 144-dpi pixels match upstream
  and the inspected native preview has the expected black rectangle.
- Inventory now records 176 missing and 135 shape-present-unverified exports out
  of 311. These structures do not complete PDFWriter/PDFStreamWriter or the full
  document context. Live trailerInfo/graph coherence, managed structures,
  enumeration/counters, writers, real fontkit, public types and browser/native
  platforms remain required. The original full rewrite goal remains open.

## Object streams and cross-reference streams

- Exported PDFObjectStream and PDFCrossRefStream on top of the existing
  PDFFlateStream/Cache adapters. Object offsets/strings use the native document
  structure formatter; cross-reference entry packing uses native `xref_stream.zig`
  and keeps upstream's 32-bit shift/width quirks for large, negative, fractional
  and non-finite values. Caches invalidate after each added entry.
- Seven differential tests compare string/size/partial-target byte output against
  pdf-lib 1.17.1 (upstream spec fixtures plus edge values), clone/context behavior,
  empty-object-stream errors, encoded content via independent zlib inflation, and
  a byte-identical PDF assembled from an object stream plus xref stream that both
  engines load. Flate bytes are verified by decoding, not by matching pako output.
- Toolchain note: renamed a test-local identifier that is a keyword in Zig 0.17.0.
- Validation: zig build test, zig build, 288 Node tests and api:check pass on
  Linux x64 (Zig 0.17.0, Node 22). Inventory now records 174 missing and 137
  shape-present-unverified exports out of 311. PDFWriter/PDFStreamWriter, managed
  structures, real fontkit, public types and browser/native platform gates remain.

## PDFWriter and PDFStreamWriter

- Exported PDFWriter and PDFStreamWriter for standalone contexts. They orchestrate
  the native-formatted header, indirect objects, PDFCrossRefSection/trailer and
  PDFObjectStream/PDFCrossRefStream classes exactly as upstream does, including
  objectsPerTick yielding, objectsPerStream chunking, uncompressed placement of
  streams/invalid objects/nonzero generations/Encrypt, and Size accounting.
  Document-owned contexts still reject enumeration/counters (unchanged), so
  `PDFDocument.save` keeps its native serializer and does not use these writers.
- Five differential tests: classic and stream writers produce byte-identical
  output to pdf-lib 1.17.1 for the upstream spec scene plus Info/ID, a generation-3
  object, PDFInvalidObject, a content stream and many small objects, across
  several objectsPerTick/objectsPerStream values; parsedObjects and setTimeout
  yield counts match; encoded output inflates to upstream object/xref stream
  contents and loads in both engines; protected helper/state shape matches.
- Independent check: pypdf strict mode reads classic and stream-writer outputs
  (`test-output/classic-writer.pdf`, `test-output/stream-writer.pdf`) and
  extracts the expected text.
- Validation: zig build test, zig build, 293 Node tests and api:check pass.
  Inventory: 172 missing, 139 shape-present-unverified of 311 exports.
  Document-context enumeration/counters, `useObjectStreams` save parity,
  managed structures, real fontkit, public types and platform gates remain.

## Upstream error classes

- Exported all 36 remaining upstream error classes from `src/core/errors.ts` and
  `src/api/errors.ts` (errors.js) with byte-identical messages, including the
  upstream `contructor` lookup quirk in UnrecognizedStreamTypeError and the
  PDFParsingError subclass hierarchy. They are real subclasses: pdf-lib 1.17.1's
  ES5 build returns plain Error instances, so `instanceof` deliberately differs
  while `message` and `String(error)` match.
- Wired into existing paths instead of generic errors: encrypted load
  (EncryptedPDFError), removePage on an empty document, foreign add/insert
  pages, custom fonts without fontkit, mismatched embedPages sources, form
  getField/typed getters, field-name validation (upstream's plain Error messages
  for empty names/empty parts), FieldAlreadyExistsError with the upstream
  conflicting partial name, rich-text reads and max-length set/text checks.
- Three tests compare messages/String() against pdf-lib for these scenarios
  (six name-conflict shapes, UTF-16 surrogate lengths, all typed getters) and
  construct every exported class with upstream arguments; four older assertions
  now expect the upstream classes.
- Parser error classes are exported but the native parser still reports its own
  error codes; mapping parser failures, upstream validator TypeError messages
  (e.g. radio `assertIsOneOf`) and `ignoreEncryption` remain open.
- Validation: zig build test, zig build, 296 Node tests and api:check pass.
  Inventory: 136 missing, 175 shape-present-unverified of 311 exports.

## Flag, character-code and constant enums

- Exported AcroFieldFlags, AcroButtonFlags, AcroTextFlags, AcroChoiceFlags,
  AnnotationFlags, CharCodes and ParseSpeeds as TypeScript-style numeric enums
  with reverse mappings and upstream key order (including CharCodes Minus/Dash
  aliasing and ParseSpeeds.Fastest = Infinity), plus RotationTypes and
  StandardFontValues.
- Two tests compare entries/order with pdf-lib and check that flags written by
  native field edits decode with the exported values in upstream's reader.
  ParseSpeeds is a constant only: `PDFDocument.load` still rejects `parseSpeed`.
- Validation: zig build test, zig build, 298 Node tests and api:check pass.
  Inventory: 127 missing, 184 shape-present-unverified of 311 exports. Next
  candidates: upstream validators/utils (`assertIs`, `assertIsOneOf`, ...) and
  their TypeError messages, Acro*/annotation low-level classes, page tree/leaf,
  PDFObjectCopier/parsers, document-context enumeration and fontkit/platforms.

## WebAssembly, browser bundle and production packaging

- `npm run build:wasm` builds `dist/bm-pdf.wasm` (wasm32-wasi, ReleaseSafe, stripped: ~1 MB,
  ~350 KB gzip; bounds/overflow checks stay on and failures trap as a JS
  `RuntimeError` instead of corrupting memory; the only WASI import,
  `random_get`, is supplied from `crypto.getRandomValues`)
  through napi-zig/emnapi. `binding.js` picks the browser-installed binding,
  the WebAssembly build (`BM_PDF_WASM=1`, or whenever no usable native addon
  loads) or the local native addon. Node.js runs the module with emnapi's own
  WASI shims, as browsers do, so `node:wasi` is not required.
- Native buffer APIs that mutated buffers nested in structs (LZW reader state,
  Flate back-references) take top-level buffers or return new bytes, since
  emnapi copies back only top-level Buffer arguments.
- `npm run build:browser` emits `dist/bm-pdf.browser.mjs` (+ minified/map): an
  ES module whose default `init(url|Response|bytes|Module)` loads the engine and
  fills the 184 named exports. A Playwright test drives Chromium through fonts
  (standard and fontkit subsets), drawing, PNG/JPEG, forms, metadata,
  attachments, load/edit/copy/embed/flatten; outputs are checked with pdf-lib
  and poppler.
- Package exports map `browser` conditions to the bundle; the native addon is
  not published. An `npm pack` consumer smoke test installs the tarball into a
  clean project, runs it from Node (WebAssembly fallback) and from an
  esbuild bundle in Chromium.
- Loading recovers malformed files like pdf-lib (object scan, merged trailers,
  object streams, missing `endobj`, wrong `/Length`, catalog repair); the nine
  pdf-lib asset PDFs in `test/fixtures/pdfs` load/edit/save with pdf-lib's
  outcomes, and saved pages render pixel-identical to pdf-lib's with poppler.
  Form appearance updates no longer re-snapshot the document per field
  (726-field form: 234 s -> 1.5 s).
- Memory: 600 create/draw/form/save + load/edit/save cycles plateau (native
  ~93 MB RSS, WebAssembly ~190 MB RSS including the linear-memory high-water
  mark, which WebAssembly cannot shrink).
- Validation: zig build test, 307 native tests, 307 WebAssembly tests, the
  Chromium e2e test and api:check pass.
- Load/save options: `ignoreEncryption` (+ `isEncrypted`), `parseSpeed`,
  `objectsPerTick` and `useObjectStreams: true` (native object streams and a
  Flate cross-reference stream, renders identical to classic output) are
  supported; option type errors match upstream. Default save keeps the loaded
  file's format (see below). `updateMetadata`
  checks Creator/CreationDate presence like upstream.
- Known limits: browsers other than Chromium are not exercised;
  `throwOnInvalidObject: true` and `capNumbers: true` are rejected; encrypted
  files are not decrypted (as upstream); 127 upstream exports (mostly
  low-level core classes) are missing; no `.d.ts`.

## Lazy core and performance rewrite

- Load indexes the cross-reference data and checks every object header; objects
  are parsed on first use (lenient re-read on parse errors). A few rows that do
  not point at their object are relocated by header scan (or dropped when the
  object is absent) instead of rebuilding the whole file.
- Save works on a layered snapshot (overrides over the loaded source) and copies
  unmodified objects verbatim; streams with an indirect /Length are copied with
  the length written direct. Files with object streams keep their unmodified
  containers behind an uncompressed cross-reference stream (a container is
  rewritten if any member changed or was removed). Natively the output is handed
  to JS without a copy.
- Drawing: rectangle/ellipse/line options cross Node-API as packed numbers
  (through linear memory under wasm); content-stream numbers use a formatter
  byte-identical to `{d}`; standard-font encoding/kerning use compile-time
  tables; save scans each page's content once for font names.
- PNG planes are deflated at the fastest level; custom fonts cache word
  widths and encode without GPOS features.
- Results and limits: [bench/RESULTS.md](bench/RESULTS.md). Native vs pdf-lib in
  Node: 15-33x on load/save, forms and standard-font drawing; 3.6-5x on images
  and custom fonts (deflate and fontkit bound). 100x is not reached: large
  load/save is bound by copying the file in and out, drawing by one Node-API
  call per operation.

## Managed structures through PDFContext

- `context.assign`/`delete`/in-place edits now reach the engine for pages, the
  catalog and the page tree (entries, `Kids` order and new leaves, `Contents`
  replacement), and for fonts, images and embedded pages (frozen as edited).
  Generated objects are materialized to stored numbers when edited. A loaded
  document keeps its page tree's number. Pages without their own `/Rotate` inherit
  the page tree's, as in pdf-lib. Remaining difference: one generation per
  object number.
- `npm run test:apps` runs pdf-lib's 18 `apps/node` integration scripts under
  both libraries and compares page counts, sizes and rendered pages (CI too).
