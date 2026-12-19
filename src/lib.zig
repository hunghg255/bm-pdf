const std = @import("std");
const napi = @import("napi");
const pdf = @import("pdf.zig");
const standard_fonts = @import("standard_fonts.zig");

const is_wasm = @import("builtin").cpu.arch.isWasm();

/// libc's malloc reuses freed large blocks; Zig's page-level allocators map
/// fresh memory for each large document buffer, paying page faults per load.
pub const napi_allocator: std.mem.Allocator = if (is_wasm) @import("wasm_heap.zig").allocator else @import("warm_pool.zig").allocator;

/// WebAssembly: std's page allocator (parser scratch stacks, caches) shares
/// the engine's heap, which grows linear memory in large steps.
pub const os = if (is_wasm) struct {
    pub const heap = struct {
        pub const page_allocator = @import("wasm_heap.zig").allocator;
    };
} else struct {};

/// On WebAssembly a failed safety check traps (a JS RuntimeError) instead of
/// printing through WASI, so safe builds need no WASI imports in browsers.
pub const panic = if (is_wasm) std.debug.no_panic else std.debug.FullPanic(std.debug.defaultPanic);
/// Natively, saved bytes are handed to JS without a copy (an external Buffer
/// freed by the garbage collector). A wasm external buffer would be a view of
/// linear memory that a later memory.grow detaches, so wasm copies them out.
const Saved = if (is_wasm) napi.Buffer else SavedBuffer;

/// napi.OwnedBuffer, except that freeing skips the safety fill: a safe
/// build's `free` overwrites the block first, which for a saved PDF (often
/// megabytes, freed by the garbage collector) writes every byte once more.
const SavedBuffer = struct {
    data: []u8,
    allocator: std.mem.Allocator,

    pub const napi_ts = .{ .literal = "Buffer" };

    const Owner = struct {
        data: []u8,
        allocator: std.mem.Allocator,

        fn finalize(_: napi.c.napi_env, _: ?*anyopaque, hint: ?*anyopaque) callconv(.c) void {
            const owner: *Owner = @ptrCast(@alignCast(hint.?));
            const allocator = owner.allocator;
            release(allocator, owner.data);
            allocator.destroy(owner);
        }
    };

    fn release(allocator: std.mem.Allocator, data: []u8) void {
        if (data.len != 0) allocator.rawFree(data, .@"1", @returnAddress());
    }

    pub fn napiAbandon(self: SavedBuffer, _: napi.Env) void {
        release(self.allocator, self.data);
    }

    pub fn toNapi(self: SavedBuffer, env: napi.Env) napi.Error!napi.c.napi_value {
        var result: napi.c.napi_value = null;
        if (self.data.len == 0) {
            try env.check(napi.c.napi_create_buffer(env.raw, 0, null, &result));
            return result;
        }
        const owner = self.allocator.create(Owner) catch {
            release(self.allocator, self.data);
            return error.OutOfMemory;
        };
        owner.* = .{ .data = self.data, .allocator = self.allocator };
        const status = napi.c.napi_create_external_buffer(env.raw, self.data.len, self.data.ptr, &Owner.finalize, owner, &result);
        if (status == .ok) return result;
        defer Owner.finalize(null, null, owner);
        if (status != .no_external_buffers_allowed) try env.check(status);
        try env.check(napi.c.napi_create_buffer_copy(env.raw, self.data.len, self.data.ptr, null, &result));
        return result;
    }
};

/// Saved PDFs: see saved_blocks.zig.
const saved_allocator = @import("saved_blocks.zig").allocator;

fn savedAllocator(call: std.mem.Allocator) std.mem.Allocator {
    return if (is_wasm) call else saved_allocator;
}

fn saved(bytes: []u8) Saved {
    return if (is_wasm) .{ .data = bytes } else .{ .data = bytes, .allocator = saved_allocator };
}

/// On wasm, JS writes drawPacked's numbers here through a Float64Array over
/// linear memory: emnapi passes such views without copying, whereas a
/// JS-heap typed array is copied into and back out of wasm memory per call.
/// (Each wasm instance has its own memory, so one scratch area suffices.)
/// It also holds the queue of drawing calls JS batches into one call.
var packed_scratch: [32768]f64 = undefined;

/// wasm: where readLentObjectScratch packs lent objects, reused across calls.
var lent_scratch: std.ArrayList(u8) = .empty;

/// wasm: byte address of the lent-object scratch area (it moves only when it
/// grows, which readLentObjectScratch reports).
pub fn lentScratchAddress() u32 {
    return if (is_wasm) @intCast(@intFromPtr(lent_scratch.items.ptr)) else 0;
}

/// wasm: bytes the engine's allocator has handed out and not freed (0
/// natively). WebAssembly memory only grows, so this, not its size, shows
/// whether work leaves memory behind.
pub fn wasmHeapLiveBytes() f64 {
    return if (is_wasm) @floatFromInt(@import("wasm_heap.zig").liveBytes()) else 0;
}

/// wasm: the arguments of the per-page calls of PDFObjectCopier
/// (readLentObjectScratch, copyContextPageScratch), written by JS before
/// each call: under emnapi every argument read is a call of its own.
var call_args: [8]f64 = @splat(0);

pub fn callArgsAddress() u32 {
    return if (is_wasm) @intCast(@intFromPtr(&call_args)) else 0;
}

/// call_args[index] as a reference part: a whole number up to `limit`.
fn callArg(index: usize, limit: u32) !u32 {
    const value = call_args[index];
    if (!(value >= 0 and value <= @as(f64, @floatFromInt(limit))) or @floor(value) != value) return error.InvalidReference;
    return @intFromFloat(value);
}

/// Byte address of the packed-options scratch area in wasm linear memory
/// (0 natively, where JS passes its own Float64Array).
pub fn packedScratchAddress() u32 {
    return if (is_wasm) @intCast(@intFromPtr(&packed_scratch)) else 0;
}

fn packedInt(value: f64) u32 {
    return if (value >= 0 and value <= std.math.maxInt(u32)) @intFromFloat(value) else std.math.maxInt(u32);
}

/// `[space, c0, c1, c2, c3]`: space -1 none, 0 RGB, 1 gray, 2 CMYK.
fn packedColor(v: []const f64) ?pdf.Color {
    if (!(v[0] >= 0 and v[0] <= 2)) return null;
    return switch (@as(u2, @intFromFloat(v[0]))) {
        0 => .{ .space = .rgb, .red = v[1], .green = v[2], .blue = v[3] },
        1 => .{ .space = .gray, .gray = v[1] },
        2 => .{ .space = .cmyk, .cyan = v[1], .magenta = v[2], .yellow = v[3], .key = v[4] },
        else => null,
    };
}

fn packedBlend(value: f64) !?@import("graphics.zig").Blend {
    if (value < 0) return null;
    const fields = @typeInfo(@import("graphics.zig").Blend).@"enum".field_names;
    if (value >= fields.len) return error.InvalidPackedOptions;
    return @fromBackingInt(@intCast(@as(u8, @intFromFloat(value))));
}

const packed_text_length = 18;

/// `[x, y, size, font, color (5), line height, rotate, x skew, y skew,
/// has opacity, opacity, blend, has max width, max width]`; null breaks
/// mean the default (a space).
fn packedText(v: *const [packed_text_length]f64, breaks: ?[]const []const u8) !pdf.TextOptions {
    return .{
        .x = v[0],
        .y = v[1],
        .size = v[2],
        .font = packedInt(v[3]),
        .color = packedColor(v[4..9]) orelse .{},
        .line_height = v[9],
        .rotate = v[10],
        .x_skew = v[11],
        .y_skew = v[12],
        .opacity = if (v[13] != 0) v[14] else null,
        .blend_mode = try packedBlend(v[15]),
        .max_width = if (v[16] != 0) v[17] else null,
        .word_breaks = breaks orelse &.{" "},
    };
}

pub const FileOptions = struct {
    mime_type: ?napi.Buffer = null,
    description: ?[]const u8 = null,
    creation_date: ?[]const u8 = null,
    modification_date: ?[]const u8 = null,
    af_relationship: ?[]const u8 = null,
};
pub const ContextEdit = struct { reference: @import("parser.zig").Ref, data: ?napi.Buffer = null };
pub const ContextScalar = struct { kind: pdf.ContextScalarKind, flag: bool, number: f64, reference: @import("parser.zig").Ref, data: napi.Buffer };
pub const ContextNode = struct { value: ContextScalar, count: usize };

/// Context nodes as one little-endian buffer, so reading an object costs one
/// JS value instead of several per node. The first byte is 0, or 1 when the
/// object is missing, or 2 when a node is unsupported (no nodes follow
/// either). Then per node its kind (ContextScalarKind) and: Boolean, a byte;
/// Number, an f64; Reference, id and generation as u32; Name, Literal, Hex
/// and Stream (the stream's bytes, followed by its dictionary), a u32 length
/// and the bytes; Array and Dictionary, a u32 count.
fn packContextNodes(allocator: std.mem.Allocator, nodes: []const pdf.ContextNode) ![]u8 {
    var size: usize = 1;
    for (nodes) |node| {
        switch (node.value.kind) {
            .Missing, .Unsupported => return allocator.dupe(u8, &.{if (node.value.kind == .Missing and nodes.len == 1) 1 else 2}),
            else => {},
        }
        size += 1 + switch (node.value.kind) {
            .Boolean => 1,
            .Number => 8,
            .Reference => 8,
            .Name, .Literal, .Hex, .Stream => 4 + node.value.data.len,
            .Array, .Dictionary => 4,
            else => 0,
        };
    }
    const output = try allocator.alloc(u8, size);
    output[0] = 0;
    var position: usize = 1;
    for (nodes) |node| {
        const value = node.value;
        output[position] = @intFromEnum(value.kind);
        position += 1;
        switch (value.kind) {
            .Boolean => {
                output[position] = @intFromBool(value.flag);
                position += 1;
            },
            .Number => {
                std.mem.writeInt(u64, output[position..][0..8], @bitCast(value.number), .little);
                position += 8;
            },
            .Reference => {
                std.mem.writeInt(u32, output[position..][0..4], value.reference.id, .little);
                std.mem.writeInt(u32, output[position + 4 ..][0..4], value.reference.generation, .little);
                position += 8;
            },
            .Name, .Literal, .Hex, .Stream => {
                std.mem.writeInt(u32, output[position..][0..4], @intCast(value.data.len), .little);
                @memcpy(output[position + 4 ..][0..value.data.len], value.data);
                position += 4 + value.data.len;
            },
            .Array, .Dictionary => {
                std.mem.writeInt(u32, output[position..][0..4], @intCast(node.count), .little);
                position += 4;
            },
            else => {},
        }
    }
    return output;
}

pub fn formatPdfDocumentStructure(allocator: std.mem.Allocator, kind: @import("document_format.zig").Kind, first: []const u16, second: []const u16) ![]u16 {
    return @import("document_format.zig").format(allocator, kind, first, second);
}

pub fn encodePdfXrefEntries(allocator: std.mem.Allocator, rows: []const []const i32, sizes: []const []const u32, widths: []const u32) !napi.Buffer {
    return .{ .data = try @import("xref_stream.zig").encode(allocator, rows, sizes, widths) };
}

/// A copy of `input` with oversized numbers capped (pdf-lib's `capNumbers`),
/// or null when it has none.
pub fn capLargeNumbers(allocator: std.mem.Allocator, input: napi.Buffer) !?napi.Buffer {
    const capped = try @import("parser.zig").capLargeNumbers(allocator, input.data) orelse return null;
    return .{ .data = capped };
}

pub fn deflatePdfBytes(allocator: std.mem.Allocator, contents: napi.Buffer) !napi.Buffer {
    return .{ .data = try @import("filters.zig").compress(allocator, allocator, contents.data) };
}

/// Tells the JS engine that native memory held for JS objects grew (or
/// shrank, for a negative change), so its collector runs as often as that
/// memory warrants. Returns the engine's new total, or -1 on failure.
/// A JS-side document version as a nonzero token (0: none).
fn versionToken(version: f64) u64 {
    return if (version >= 0 and version < 9007199254740992) @as(u64, @intFromFloat(version)) + 1 else 0;
}

pub fn adjustExternalMemory(env: napi.Env, change: f64) f64 {
    var adjusted: i64 = 0;
    const status = napi.c.napi_adjust_external_memory(env.raw, @intFromFloat(change), &adjusted);
    return if (@intFromEnum(status) == 0) @floatFromInt(adjusted) else -1;
}

/// zlib 1.2.8's level-6 output for `contents`, for the low-level PDFContext.
pub fn deflateZlibCompatible(allocator: std.mem.Allocator, contents: napi.Buffer) !napi.Buffer {
    return .{ .data = try @import("zlib_deflate.zig").compress(allocator, allocator, contents.data) };
}

pub const DecodedPng = struct { width: u32, height: u32, color: u8, rgb: napi.Buffer, alpha: napi.Buffer };

/// A PNG's 8-bit RGB and alpha planes, for the low-level PngEmbedder.
pub fn decodePngImage(allocator: std.mem.Allocator, input: napi.Buffer) !DecodedPng {
    const pixels = try @import("images.zig").pngPixels(allocator, input.data);
    return .{ .width = pixels.width, .height = pixels.height, .color = pixels.color, .rgb = .{ .data = pixels.rgb }, .alpha = .{ .data = pixels.alpha } };
}

pub const HexReaderBlock = struct { data: napi.Buffer, first_digit: i32, eof: bool };

pub fn decodeAsciiHexBlock(allocator: std.mem.Allocator, bytes: napi.Buffer, first_digit: i32) !HexReaderBlock {
    const result = try @import("reader_blocks.zig").hexBlock(allocator, bytes.data, first_digit);
    return .{ .data = .{ .data = result.data }, .first_digit = result.first_digit, .eof = result.eof };
}

pub fn decodeAscii85Group(allocator: std.mem.Allocator, input: napi.Buffer) !napi.Buffer {
    return .{ .data = try @import("reader_blocks.zig").ascii85Group(allocator, input.data) };
}

pub fn decodeRunLengthBlock(allocator: std.mem.Allocator, header: napi.Buffer, literal: napi.Buffer) !napi.Buffer {
    return .{ .data = try @import("reader_blocks.zig").runLengthBlock(allocator, header.data, literal.data) };
}

pub const FlateReaderTable = struct { codes: napi.Buffer, max_length: u4 };

pub fn buildFlateHuffman(allocator: std.mem.Allocator, lengths: napi.Buffer) !FlateReaderTable {
    const table = try @import("flate_reader.zig").huffman(allocator, lengths.data);
    return .{ .codes = .{ .data = std.mem.sliceAsBytes(table.codes) }, .max_length = table.max_length };
}

pub fn copyFlateMatch(buffer: napi.Buffer, position: u32, distance: u32, length: u32) !void {
    try @import("flate_reader.zig").copyMatch(buffer.data, position, distance, length);
}

pub fn expandFlateMatch(allocator: std.mem.Allocator, window: napi.Buffer, distance: u32, length: u32) !napi.Buffer {
    return .{ .data = try @import("flate_reader.zig").expandMatch(allocator, window.data, distance, length) };
}

// The dictionary arrays are separate top-level arguments: on WebAssembly,
// napi-zig copies writes to Buffer arguments (not to struct fields) back to JS.
pub fn stepLzwReader(values: napi.Buffer, lengths: napi.Buffer, previous: napi.Buffer, sequence: napi.Buffer, state: @import("lzw_reader.zig").State, code: ?u16) !@import("lzw_reader.zig").Result {
    if (lengths.data.len != 8192 or previous.data.len != 8192) return error.InvalidLzwReaderArrays;
    return @import("lzw_reader.zig").step(.{
        .values = values.data,
        .lengths = std.mem.bytesAsSlice(u16, lengths.data),
        .previous = std.mem.bytesAsSlice(u16, previous.data),
        .sequence = sequence.data,
    }, state, code);
}

pub fn fontWidth(font: u32, text: []const u8, size: f64) !f64 {
    return standard_fonts.width(font, text, size);
}

pub fn fontHeight(font: u32, size: f64, descender: bool) !f64 {
    return standard_fonts.height(font, size, descender);
}

pub fn fontSizeAtHeight(font: u32, height: f64) !f64 {
    return standard_fonts.sizeAtHeight(font, height);
}

pub fn fontCharacterSet(allocator: std.mem.Allocator, font: u32) ![]u32 {
    return standard_fonts.characterSet(allocator, font);
}

pub fn encodeFontText(allocator: std.mem.Allocator, font: u32, text: []const u8) ![]const u8 {
    return standard_fonts.encodeHex(allocator, font, text);
}

pub fn encodeGlyphs(allocator: std.mem.Allocator, glyphs: []const u32) ![]const u8 {
    return pdf.custom_fonts.encode(allocator, glyphs);
}

/// A 64-bit content hash (hex) of a byte buffer, used as a cache key for
/// parsed fonts.
pub fn contentHash(allocator: std.mem.Allocator, data: napi.Buffer) ![]const u8 {
    const hash = std.hash.Wyhash.hash(0x6d2f5a1b, data.data);
    return std.fmt.allocPrint(allocator, "{x:0>16}-{d}", .{ hash, data.data.len });
}

pub fn cleanFontText(allocator: std.mem.Allocator, text: []const u8) ![]const u8 {
    return standard_fonts.cleanText(allocator, text);
}

pub fn cleanTextUnits(allocator: std.mem.Allocator, units: []const u16) ![]u16 {
    return @import("text_utils.zig").clean(allocator, units);
}

pub fn formatPdfContainer(allocator: std.mem.Allocator, parts: []const []const u16, dictionary: bool) ![]u16 {
    return @import("container_format.zig").format(allocator, parts, dictionary);
}

pub fn formatPdfNumber(allocator: std.mem.Allocator, value: f64) ![]const u8 {
    if (!std.math.isFinite(value)) return error.NonFiniteNumber;
    return std.fmt.allocPrint(allocator, "{d}", .{if (value == 0) @as(f64, 0) else value});
}

pub fn formatPdfName(allocator: std.mem.Allocator, units: []const u16) ![]const u8 {
    var output: std.Io.Writer.Allocating = .init(allocator);
    defer output.deinit();
    try output.writer.writeByte('/');
    for (units) |unit| {
        if (unit >= 33 and unit <= 126 and std.mem.indexOfScalar(u8, "()<>[]{}/%#", @intCast(unit)) == null) {
            try output.writer.writeByte(@intCast(unit));
        } else try output.writer.print("#{X:0>2}", .{unit});
    }
    return allocator.dupe(u8, output.written());
}

pub fn formatPdfOperator(allocator: std.mem.Allocator, name: []const u8, arguments: []const []const u8) ![]const u8 {
    if (name.len == 0) return error.InvalidOperatorName;
    for (name) |byte| if (!std.ascii.isAlphanumeric(byte) and std.mem.indexOfScalar(u8, "*'\"", byte) == null) return error.InvalidOperatorName;
    var output: std.Io.Writer.Allocating = .init(allocator);
    defer output.deinit();
    for (arguments) |argument| {
        try output.writer.writeAll(argument);
        try output.writer.writeByte(' ');
    }
    try output.writer.writeAll(name);
    return allocator.dupe(u8, output.written());
}

pub fn formatPdfText(allocator: std.mem.Allocator, value: []const u8) ![]const u8 {
    return pdf.textToHex(allocator, value);
}

pub fn decodePdfText(allocator: std.mem.Allocator, input: napi.Buffer) ![]const u8 {
    return pdf.decodeText(allocator, input.data);
}

pub fn decodePdfLiteral(allocator: std.mem.Allocator, input: napi.Buffer) !napi.Buffer {
    if (input.data.len < 2 or input.data[0] != '(' or input.data[input.data.len - 1] != ')') return error.InvalidLiteralString;
    const bytes = input.data[1 .. input.data.len - 1];
    var output: std.Io.Writer.Allocating = .init(allocator);
    defer output.deinit();
    var position: usize = 0;
    while (position < bytes.len) {
        var byte = bytes[position];
        position += 1;
        if (byte == '\\') {
            if (position == bytes.len) break;
            byte = bytes[position];
            position += 1;
            switch (byte) {
                10, 13 => continue,
                'n' => byte = 10,
                'r' => byte = 13,
                't' => byte = 9,
                'b' => byte = 8,
                'f' => byte = 12,
                8 => byte = '\\',
                '0'...'7' => {
                    var octal: u16 = byte - '0';
                    var count: usize = 1;
                    while (count < 3 and position < bytes.len and bytes[position] >= '0' and bytes[position] <= '7') : (count += 1) {
                        octal = octal * 8 + bytes[position] - '0';
                        position += 1;
                    }
                    byte = @truncate(octal);
                },
                else => {},
            }
        }
        try output.writer.writeByte(byte);
    }
    return .{ .data = try allocator.dupe(u8, output.written()) };
}

pub fn rewritePdf(allocator: std.mem.Allocator, input: napi.Buffer) !napi.Buffer {
    const parser = @import("parser.zig");
    const source = try parser.Source.load(allocator, input.data);
    defer source.deinit(allocator);
    var arena = @import("arena.zig").Arena.init(allocator);
    defer arena.deinit();
    var snapshot = try source.snapshot(arena.allocator());
    return .{ .data = try snapshot.save(allocator) };
}

pub const NativeDocument = struct {
    _document: pdf.Document,

    pub fn init() NativeDocument {
        return .{ ._document = pdf.Document.init(napi.allocator) };
    }

    /// The input is copied: callers may reuse or clear their buffer after
    /// load, and objects are parsed lazily from these bytes.
    pub fn load(input: napi.Buffer) !NativeDocument {
        return .{ ._document = try pdf.Document.load(napi.allocator, input.data) };
    }

    pub fn loadWithOptions(input: napi.Buffer, ignore_encryption: bool) !NativeDocument {
        return .{ ._document = try pdf.Document.loadWithOptions(napi.allocator, input.data, .{ .ignore_encryption = ignore_encryption }) };
    }

    /// Offset of the first object pdf-lib's parser would reject, or null.
    pub fn firstInvalidObject(input: napi.Buffer) !?f64 {
        const offset = try @import("parser.zig").firstInvalidObject(napi.allocator, input.data) orelse return null;
        return @floatFromInt(offset);
    }

    pub fn isEncrypted(self: *NativeDocument) bool {
        return self._document.isEncrypted();
    }

    pub fn deinit(self: *NativeDocument) void {
        self._document.deinit();
    }

    pub fn insertPage(self: *NativeDocument, index: u32, width: f64, height: f64) !u32 {
        return self._document.insertPage(index, width, height);
    }

    pub fn removePage(self: *NativeDocument, index: u32) !void {
        try self._document.removePage(index);
    }

    pub fn insertExistingPage(self: *NativeDocument, index: u32, id: u32) !void {
        try self._document.insertExistingPage(index, id);
    }

    /// `version` is the donor's mutation version (0 when unknown): equal
    /// nonzero versions mean the donor did not change in between.
    pub fn copyPages(self: *NativeDocument, allocator: std.mem.Allocator, donor: *NativeDocument, indices: []const u32, version: f64) ![]u32 {
        const token: u64 = if (version >= 1 and version < 9007199254740992) @intFromFloat(version) else 0;
        return self._document.copyPagesVersioned(&donor._document, indices, token, allocator);
    }

    /// `copyPages` returning `[id, number, generation]` per copied page.
    /// (A typed array: one conversion instead of one per element.)
    pub fn copyPagesWithReferences(self: *NativeDocument, allocator: std.mem.Allocator, donor: *NativeDocument, indices: []const u32, version: f64) !napi.TypedArray(u32) {
        const ids = try self.copyPages(allocator, donor, indices, version);
        defer allocator.free(ids);
        const values = try allocator.alloc(u32, ids.len * 3);
        for (ids, 0..) |id, index| {
            const reference = try self._document.pageReference(id);
            values[index * 3 ..][0..3].* = .{ id, reference.id, reference.generation };
        }
        return .{ .data = values };
    }

    pub fn getPageIds(self: *NativeDocument, allocator: std.mem.Allocator) ![]u32 {
        const ids = try allocator.alloc(u32, self._document.pages.items.len);
        for (self._document.pages.items, ids) |page, *id| id.* = page.id;
        return ids;
    }

    /// Every page's id with its object reference, `[id, number, generation]`
    /// per page in page order (references reserved where missing).
    pub fn pageIdsAndReferences(self: *NativeDocument, allocator: std.mem.Allocator) !napi.TypedArray(u32) {
        const pages = self._document.pages.items;
        const values = try allocator.alloc(u32, pages.len * 3);
        for (pages, 0..) |page, index| {
            const reference = page.reference orelse try self._document.pageReference(page.id);
            values[index * 3 ..][0..3].* = .{ page.id, reference.id, reference.generation };
        }
        return .{ .data = values };
    }

    pub fn getPageCount(self: *NativeDocument) u32 {
        return @intCast(self._document.pages.items.len);
    }

    pub fn getSize(self: *NativeDocument, id: u32) !pdf.Size {
        return self._document.getSize(id);
    }

    pub fn setSize(self: *NativeDocument, id: u32, width: f64, height: f64) !void {
        try self._document.setSize(id, width, height);
    }

    pub fn getBox(self: *NativeDocument, id: u32, kind: u32) !pdf.Box {
        return self._document.getBox(id, kind);
    }

    pub fn setBox(self: *NativeDocument, id: u32, kind: u32, box: pdf.Box) !void {
        try self._document.setBox(id, kind, box);
    }

    pub fn resetPosition(self: *NativeDocument, id: u32) !void {
        try self._document.resetPosition(id);
    }

    pub fn transformContent(self: *NativeDocument, id: u32, horizontal: f64, vertical: f64, translate: bool) !void {
        try self._document.transformContent(id, horizontal, vertical, translate);
    }

    pub fn scaleAnnotations(self: *NativeDocument, id: u32, horizontal: f64, vertical: f64) !void {
        try self._document.scaleAnnotations(id, horizontal, vertical);
    }

    pub fn scalePage(self: *NativeDocument, id: u32, horizontal: f64, vertical: f64) !void {
        try self._document.scalePage(id, horizontal, vertical);
    }

    pub fn setRotation(self: *NativeDocument, id: u32, angle: i32) !void {
        try self._document.setRotation(id, angle);
    }

    pub fn getRotation(self: *NativeDocument, id: u32) !i32 {
        return self._document.getRotation(id);
    }

    pub fn setMetadata(self: *NativeDocument, field: u32, value: []const u8) !void {
        try self._document.setMetadata(field, value);
    }

    pub fn updateInfo(self: *NativeDocument, producer: []const u8, date: []const u8) !void {
        try self._document.updateInfo(producer, date);
    }

    pub fn appendExistingPage(self: *NativeDocument, id: u32) !void {
        try self._document.appendExistingPage(id);
    }

    pub fn getMetadata(self: *NativeDocument, allocator: std.mem.Allocator, field: u32) !?[]const u8 {
        return self._document.getMetadata(field, allocator);
    }

    pub fn hasViewerPreferences(self: *NativeDocument) !bool {
        return self._document.hasViewerPreferences();
    }

    pub fn ensureViewerPreferences(self: *NativeDocument) !void {
        try self._document.ensureViewerPreferences();
    }

    pub fn getViewerPreference(self: *NativeDocument, allocator: std.mem.Allocator, field: u32) !pdf.viewer_preferences.Value {
        return self._document.getViewerPreference(allocator, field);
    }

    pub fn setViewerPreference(self: *NativeDocument, field: u32, value: pdf.viewer_preferences.Value) !void {
        try self._document.setViewerPreference(field, value);
    }

    pub fn setLanguage(self: *NativeDocument, value: napi.Buffer) !void {
        try self._document.setLanguage(value.data);
    }

    pub fn displayDocumentTitle(self: *NativeDocument) !void {
        try self._document.displayDocumentTitle();
    }

    pub fn attachFile(self: *NativeDocument, bytes: napi.Buffer, name: []const u8, legacy: napi.Buffer, options: FileOptions) !void {
        try self._document.attachFile(bytes.data, name, legacy.data, .{
            .mime_type = if (options.mime_type) |value| value.data else null,
            .description = options.description,
            .creation_date = options.creation_date,
            .modification_date = options.modification_date,
            .af_relationship = options.af_relationship,
        });
    }

    pub fn addDocumentJavaScript(self: *NativeDocument, name: []const u8, script: []const u8) !void {
        try self._document.addDocumentJavaScript(name, script);
    }

    pub fn drawText(self: *NativeDocument, id: u32, text: []const u8, options: pdf.TextOptions) !void {
        try self._document.drawText(id, text, options);
    }

    /// `drawText` with its numbers packed (see packedText): reading an
    /// options object costs a property lookup per field.
    pub fn drawTextPacked(self: *NativeDocument, id: u32, text: []const u8, values: napi.TypedArray(f64), breaks: ?[]const []const u8) !void {
        if (values.data.len < packed_text_length) return error.InvalidPackedOptions;
        try self._document.drawText(id, text, try packedText(values.data[0..packed_text_length], breaks));
    }

    /// wasm: `drawTextPacked` reading the scratch area.
    pub fn drawTextPackedScratch(self: *NativeDocument, id: u32, text: []const u8, breaks: ?[]const []const u8) !void {
        if (!is_wasm) return error.InvalidPackedOptions;
        try self._document.drawText(id, text, try packedText(packed_scratch[0..packed_text_length], breaks));
    }

    pub fn embedCustomFont(self: *NativeDocument, data: napi.Buffer, info: pdf.custom_fonts.Info, glyphs: []const pdf.custom_fonts.Glyph) !u32 {
        return self._document.embedCustomFont(data.data, info, glyphs);
    }

    pub fn contextObjectLimit(self: *NativeDocument) u32 {
        return self._document.contextObjectLimit();
    }

    pub fn contextHeaderVersion(self: *NativeDocument) @import("document_format.zig").HeaderVersion {
        return if (self._document.source) |source| source.header_version else .{};
    }

    /// The number of PDFContext.nextRef(); its generation is 0.
    pub fn nextContextReference(self: *NativeDocument) !u32 {
        return (try self._document.nextContextReference()).id;
    }

    /// PDFContext.register: a new number, claimed for JS at once (no object
    /// has it, so there is no state to check). One call and a plain number:
    /// under WebAssembly each call and each object crossing costs more than
    /// the work.
    pub fn registerContextReference(self: *NativeDocument) !u32 {
        const reference = try self._document.nextContextReference();
        try self._document.markLent(reference.id);
        self._document.claimContextReference(reference);
        return reference.id;
    }

    pub fn claimContextReference(self: *NativeDocument, id: u32) !void {
        try self._document.markLent(id);
        self._document.claimContextReference(.{ .id = id });
    }

    pub fn contextObjectState(self: *NativeDocument, reference: @import("parser.zig").Ref) !u32 {
        return self._document.contextObjectState(reference);
    }

    pub fn contextObjectIsStream(self: *NativeDocument, reference: @import("parser.zig").Ref) bool {
        return self._document.contextObjectIsStream(reference);
    }

    pub fn readContextScalar(self: *NativeDocument, allocator: std.mem.Allocator, reference: @import("parser.zig").Ref) !ContextScalar {
        try self._document.markLent(reference.id);
        const value = try self._document.readContextScalar(allocator, reference);
        return .{ .kind = value.kind, .flag = value.flag, .number = value.number, .reference = value.reference, .data = .{ .data = @constCast(value.data) } };
    }

    pub fn readContextObject(self: *NativeDocument, allocator: std.mem.Allocator, reference: @import("parser.zig").Ref) ![]ContextNode {
        try self._document.markLent(reference.id);
        const nodes = try self._document.readContextObject(allocator, reference);
        const result = try allocator.alloc(ContextNode, nodes.len);
        for (nodes, result) |node, *converted| {
            const value = node.value;
            converted.* = .{ .value = .{ .kind = value.kind, .flag = value.flag, .number = value.number, .reference = value.reference, .data = .{ .data = @constCast(value.data) } }, .count = node.count };
        }
        return result;
    }

    pub fn contextStreamMatches(self: *NativeDocument, reference: @import("parser.zig").Ref, bytes: napi.Buffer) bool {
        return self._document.contextStreamMatches(reference, bytes.data);
    }

    /// The low-level PDFObjectCopier's native copy (see
    /// Document.copyContextObject): the copy's object number (its
    /// generation is 0), or -1 when nothing was copied because the copy
    /// reaches objects the JS context must check for edits first; those are
    /// then listed by contextCopyLent. `checked` copies anyway.
    /// `donor_version`: the JS side's version of the donor (0: unknown),
    /// under which the engine indexes its managed objects once.
    pub fn copyContextObject(self: *NativeDocument, session: u32, donor: *NativeDocument, reference: @import("parser.zig").Ref, checked: bool, donor_version: f64) !f64 {
        const result = try self._document.copyContextObject(session, &donor._document, reference, checked, versionToken(donor_version));
        return if (result) |copied| @floatFromInt(copied.id) else -1;
    }

    /// Names the document copier session `session` copies from (kept alive
    /// by the caller while it copies), so each copy passes only numbers.
    pub fn setContextCopySource(self: *NativeDocument, session: u32, donor: *NativeDocument) !void {
        try self._document.setContextCopySource(session, &donor._document);
    }

    /// copyContextObject from the session's document, the reference given as
    /// number and generation.
    pub fn copyContextObjectFrom(self: *NativeDocument, session: u32, number: u32, generation: u32, checked: bool, donor_version: f64) !f64 {
        if (generation > std.math.maxInt(u16)) return error.InvalidReference;
        const result = try self._document.copyContextObjectFrom(session, .{ .id = number, .generation = @intCast(generation) }, checked, versionToken(donor_version));
        return if (result) |copied| @floatFromInt(copied.id) else -1;
    }

    /// Document.copyContextPage, packed into a new buffer: a status byte (0:
    /// copied, then the copied page's entries; 1: lent objects to check, see
    /// contextCopyLent; 2: not a page the engine copies).
    pub fn copyContextPage(self: *NativeDocument, allocator: std.mem.Allocator, session: u32, number: u32, generation: u32, checked: bool, donor_version: f64) !napi.Buffer {
        if (generation > std.math.maxInt(u16)) return error.InvalidReference;
        var output: std.ArrayList(u8) = .empty;
        errdefer output.deinit(allocator);
        _ = try self._document.copyContextPage(allocator, &output, session, .{ .id = number, .generation = @intCast(generation) }, checked, versionToken(donor_version));
        return .{ .data = try output.toOwnedSlice(allocator) };
    }

    /// wasm: copyContextPage into the lent-object scratch area (see
    /// readLentObjectScratch for the result).
    /// The arguments of copyContextPage are read from call_args: session,
    /// number, generation, checked (0 or 1), donor version.
    pub fn copyContextPageScratch(self: *NativeDocument) !f64 {
        if (!is_wasm) return error.InvalidPackedOptions;
        const session = try callArg(0, std.math.maxInt(u32));
        const reference: @import("parser.zig").Ref = .{ .id = try callArg(1, std.math.maxInt(u32)), .generation = @intCast(try callArg(2, std.math.maxInt(u16))) };
        const before = lent_scratch.items.ptr;
        _ = try self._document.copyContextPage(napi_allocator, &lent_scratch, session, reference, call_args[3] != 0, versionToken(call_args[4]));
        const length: f64 = @floatFromInt(lent_scratch.items.len);
        return if (lent_scratch.items.ptr == before) length else -length - 1;
    }

    /// `[number, generation, ...]` of the objects the last copyContextObject
    /// that copied nothing reached.
    pub fn contextCopyLent(self: *NativeDocument, allocator: std.mem.Allocator) ![]u32 {
        return allocator.dupe(u32, self._document.context_copy_lent.items);
    }

    /// readContextObject's nodes in one buffer (see packContextNodes).
    pub fn readContextObjectPacked(self: *NativeDocument, allocator: std.mem.Allocator, reference: @import("parser.zig").Ref) !napi.Buffer {
        try self._document.markLent(reference.id);
        return .{ .data = try packContextNodes(allocator, try self._document.readContextObject(allocator, reference)) };
    }

    /// An object as a document's JS context lends it, in one call: the stored
    /// object, else (pages, the catalog and other managed structures) the
    /// object in the graph as it would be saved now, after dropping a stale
    /// graph view (`stale`). packContextNodes' buffer, whose status byte is 3
    /// for a graph object read without error.
    pub fn readLentObjectPacked(self: *NativeDocument, allocator: std.mem.Allocator, reference: @import("parser.zig").Ref, stale: bool, version: f64) !napi.Buffer {
        self._document.managed_token = versionToken(version);
        defer self._document.managed_token = 0;
        return .{ .data = try self._document.packLentObject(allocator, reference, stale) };
    }

    /// wasm: readLentObjectPacked into the lent-object scratch area, so no
    /// buffer is created per call. Returns the packed length, negated minus
    /// one when the area moved (read lentScratchAddress again).
    /// The arguments are read from call_args: number, generation, stale (0
    /// or 1), version.
    pub fn readLentObjectScratch(self: *NativeDocument) !f64 {
        if (!is_wasm) return error.InvalidPackedOptions;
        const reference: @import("parser.zig").Ref = .{ .id = try callArg(0, std.math.maxInt(u32)), .generation = @intCast(try callArg(1, std.math.maxInt(u16))) };
        const stale = call_args[2] != 0;
        self._document.managed_token = versionToken(call_args[3]);
        defer self._document.managed_token = 0;
        const before = lent_scratch.items.ptr;
        try self._document.packLentObjectInto(napi_allocator, &lent_scratch, reference, stale);
        const length: f64 = @floatFromInt(lent_scratch.items.len);
        return if (lent_scratch.items.ptr == before) length else -length - 1;
    }

    /// graphObject's nodes in one buffer (see packContextNodes).
    pub fn graphObjectPacked(self: *NativeDocument, allocator: std.mem.Allocator, reference: @import("parser.zig").Ref) !napi.Buffer {
        try self._document.markLent(reference.id);
        return .{ .data = try packContextNodes(allocator, try self._document.graphObject(allocator, reference)) };
    }

    pub fn graphObject(self: *NativeDocument, allocator: std.mem.Allocator, reference: @import("parser.zig").Ref) ![]ContextNode {
        try self._document.markLent(reference.id);
        const nodes = try self._document.graphObject(allocator, reference);
        const result = try allocator.alloc(ContextNode, nodes.len);
        for (nodes, result) |node, *converted| {
            const value = node.value;
            converted.* = .{ .value = .{ .kind = value.kind, .flag = value.flag, .number = value.number, .reference = value.reference, .data = .{ .data = @constCast(value.data) } }, .count = node.count };
        }
        return result;
    }

    pub fn graphReferences(self: *NativeDocument, allocator: std.mem.Allocator) ![]@import("parser.zig").Ref {
        return self._document.graphReferences(allocator);
    }

    pub fn graphTrailer(self: *NativeDocument, allocator: std.mem.Allocator) ![]ContextNode {
        const nodes = try self._document.graphTrailer(allocator);
        const result = try allocator.alloc(ContextNode, nodes.len);
        for (nodes, result) |node, *converted| {
            const value = node.value;
            converted.* = .{ .value = .{ .kind = value.kind, .flag = value.flag, .number = value.number, .reference = value.reference, .data = .{ .data = @constCast(value.data) } }, .count = node.count };
        }
        return result;
    }

    pub fn graphRoot(self: *NativeDocument) !@import("parser.zig").Ref {
        return self._document.graphRoot();
    }

    pub fn graphInvalidate(self: *NativeDocument) void {
        self._document.dropGraphView();
    }

    /// Undoes a copy that stopped at lent objects and was kept numbered for
    /// its retry (see Document.suspended_copy), when it will not be retried.
    pub fn discardContextCopy(self: *NativeDocument) void {
        self._document.discardSuspendedCopy();
    }

    pub fn ensureCatalogObject(self: *NativeDocument) !@import("parser.zig").Ref {
        return self._document.ensureCatalogObject();
    }

    pub fn selectPageFont(self: *NativeDocument, id: u32, font: u32) !void {
        try self._document.selectPageFont(id, font);
    }

    pub fn setCatalogEntry(self: *NativeDocument, key: []const u8, data: ?napi.Buffer) !void {
        try self._document.setCatalogEntry(key, if (data) |value| value.data else null);
    }

    pub fn setPageEntry(self: *NativeDocument, id: u32, key: []const u8, data: ?napi.Buffer) !void {
        try self._document.setPageEntry(id, key, if (data) |value| value.data else null);
    }

    pub fn setPageTreeEntry(self: *NativeDocument, key: []const u8, data: ?napi.Buffer) !void {
        try self._document.setPageTreeEntry(key, if (data) |value| value.data else null);
    }

    /// The page tree's reference as the graph view (JS) reads it.
    pub fn contextPageTreeReference(self: *NativeDocument) !@import("parser.zig").Ref {
        return self._document.pageTreeReference();
    }

    /// See Document.contextObjectRole.
    pub fn contextObjectRole(self: *NativeDocument, reference: @import("parser.zig").Ref) !u32 {
        return self._document.contextObjectRole(reference);
    }

    pub fn freezeManagedObject(self: *NativeDocument, reference: @import("parser.zig").Ref) !void {
        try self._document.freezeManaged(reference);
    }

    pub fn materializeSyntheticObject(self: *NativeDocument, reference: @import("parser.zig").Ref) !@import("parser.zig").Ref {
        return self._document.materializeSynthetic(reference);
    }

    pub fn syncContextObjects(self: *NativeDocument, allocator: std.mem.Allocator, edits: []const ContextEdit) !void {
        const converted = try allocator.alloc(pdf.object_bridge.Edit, edits.len);
        for (edits, converted) |edit, *value| value.* = .{ .reference = edit.reference, .data = if (edit.data) |data| data.data else null };
        try self._document.syncContextObjects(converted);
    }

    pub fn findAnnotationPage(self: *NativeDocument, reference: ?@import("parser.zig").Ref) !?u32 {
        return self._document.findPageForAnnotationReference(reference);
    }

    pub fn pageReference(self: *NativeDocument, id: u32) !@import("parser.zig").Ref {
        return self._document.pageReference(id);
    }

    pub fn fontReference(self: *NativeDocument, id: u32) !@import("parser.zig").Ref {
        return self._document.fontReference(id);
    }

    pub fn imageReference(self: *NativeDocument, id: u32) !@import("parser.zig").Ref {
        return self._document.imageReference(id);
    }

    pub fn embeddedPageReference(self: *NativeDocument, id: u32) !@import("parser.zig").Ref {
        return self._document.embeddedPageReference(id);
    }

    pub fn embedStandardFont(self: *NativeDocument, standard: u32, name: []const u8) !u32 {
        return self._document.embedStandardFont(standard, name);
    }

    pub fn updateCustomFont(self: *NativeDocument, id: u32, data: napi.Buffer, glyphs: []const pdf.custom_fonts.Glyph) !void {
        try self._document.updateCustomFont(id, data.data, glyphs);
    }

    pub fn customFontWidth(self: *NativeDocument, id: u32, advances: []const f64, size: f64) !f64 {
        return (try self._document.customFont(id)).width(advances, size);
    }

    pub fn customFontHeight(self: *NativeDocument, id: u32, size: f64, descender: bool) !f64 {
        return (try self._document.customFont(id)).height(size, descender);
    }

    pub fn customFontSizeAtHeight(self: *NativeDocument, id: u32, height: f64) !f64 {
        return (try self._document.customFont(id)).sizeAtHeight(height);
    }

    pub fn drawGlyphLines(self: *NativeDocument, id: u32, lines: []const []const u32, options: pdf.TextOptions) !void {
        try self._document.drawGlyphLines(id, lines, options);
    }

    pub fn validateTextOptions(self: *NativeDocument, id: u32, options: pdf.TextOptions) !void {
        try self._document.validateTextOptions(id, options);
    }

    pub fn drawRectangle(self: *NativeDocument, id: u32, options: pdf.RectangleOptions) !void {
        try self._document.drawRectangle(id, options);
    }

    pub fn drawEllipse(self: *NativeDocument, id: u32, options: pdf.RectangleOptions) !void {
        try self._document.drawEllipse(id, options);
    }

    pub fn drawSvgPath(self: *NativeDocument, id: u32, path: []const u8, options: pdf.RectangleOptions, scale: f64) !void {
        try self._document.drawSvgPath(id, path, options, scale);
    }

    pub fn drawLine(self: *NativeDocument, id: u32, options: pdf.LineOptions) !void {
        try self._document.drawLine(id, options);
    }

    /// The hot drawing calls with their options packed as numbers by
    /// lib/index.js (`packRectangle`/`packLine`): reading a JS object costs one
    /// property lookup per field. `kind` is 0 rectangle, 1 ellipse, 2 line.
    pub fn drawPacked(self: *NativeDocument, id: u32, kind: u32, values: napi.TypedArray(f64), count: u32) !void {
        if (count > values.data.len) return error.InvalidPackedOptions;
        try self.drawPackedValues(id, kind, values.data[0..count]);
    }

    /// wasm: `drawPacked` with the numbers already written into the scratch
    /// area (see packedScratchAddress), so no typed array crosses the call.
    pub fn drawPackedScratch(self: *NativeDocument, id: u32, kind: u32, count: u32) !void {
        if (!is_wasm or count > packed_scratch.len) return error.InvalidPackedOptions;
        try self.drawPackedValues(id, kind, packed_scratch[0..count]);
    }

    /// Queued drawing calls, each `[page id, kind, n, n packed numbers]`,
    /// drawn in order.
    pub fn drawPackedBatch(self: *NativeDocument, values: napi.TypedArray(f64), count: u32) !void {
        if (count > values.data.len) return error.InvalidPackedOptions;
        try self.drawPackedQueue(values.data[0..count]);
    }

    pub fn drawPackedScratchBatch(self: *NativeDocument, count: u32) !void {
        if (!is_wasm or count > packed_scratch.len) return error.InvalidPackedOptions;
        try self.drawPackedQueue(packed_scratch[0..count]);
    }

    fn drawPackedQueue(self: *NativeDocument, v: []const f64) !void {
        var index: usize = 0;
        while (index < v.len) {
            if (v.len - index < 3) return error.InvalidPackedOptions;
            const count = packedInt(v[index + 2]);
            if (count > v.len - index - 3) return error.InvalidPackedOptions;
            try self.drawPackedValues(packedInt(v[index]), packedInt(v[index + 1]), v[index + 3 ..][0..count]);
            index += 3 + count;
        }
    }

    fn drawPackedValues(self: *NativeDocument, id: u32, kind: u32, v: []const f64) !void {
        switch (kind) {
            0, 1 => {
                if (v.len < 26 or v.len != 26 + packedInt(v[25])) return error.InvalidPackedOptions;
                const options = pdf.RectangleOptions{
                    .x = v[0],
                    .y = v[1],
                    .width = v[2],
                    .height = v[3],
                    .color = packedColor(v[4..9]),
                    .border_color = packedColor(v[9..14]),
                    .border_width = v[14],
                    .rotate = v[15],
                    .x_skew = v[16],
                    .y_skew = v[17],
                    .opacity = if (v[18] != 0) v[19] else null,
                    .border_opacity = if (v[20] != 0) v[21] else null,
                    .blend_mode = try packedBlend(v[22]),
                    .border_dash_phase = v[23],
                    .border_line_cap = if (v[24] < 0) null else packedInt(v[24]),
                    .border_dash_array = v[26..],
                };
                if (kind == 0) try self._document.drawRectangle(id, options) else try self._document.drawEllipse(id, options);
            },
            2 => {
                if (v.len < 16 or v.len != 16 + packedInt(v[15])) return error.InvalidPackedOptions;
                try self._document.drawLine(id, .{
                    .start = .{ .x = v[0], .y = v[1] },
                    .end = .{ .x = v[2], .y = v[3] },
                    .thickness = v[4],
                    .color = packedColor(v[5..10]) orelse .{},
                    .opacity = if (v[10] != 0) v[11] else null,
                    .blend_mode = try packedBlend(v[12]),
                    .dash_phase = v[13],
                    .line_cap = if (v[14] < 0) null else packedInt(v[14]),
                    .dash_array = v[16..],
                });
            },
            else => return error.InvalidPackedOptions,
        }
    }

    pub fn pushOperators(self: *NativeDocument, id: u32, input: napi.Buffer) !void {
        try self._document.pushOperators(id, input.data);
    }

    pub fn embedImage(self: *NativeDocument, input: napi.Buffer, as_jpeg: bool) !pdf.ImageInfo {
        return self._document.embedImage(input.data, as_jpeg);
    }

    pub fn drawImage(self: *NativeDocument, id: u32, image: u32, options: pdf.ImageOptions) !void {
        try self._document.drawImage(id, image, options);
    }

    pub fn embedPages(self: *NativeDocument, allocator: std.mem.Allocator, donor: *NativeDocument, options: []const pdf.embedded_pages.Options) ![]pdf.embedded_pages.Info {
        return self._document.embedPages(&donor._document, options, allocator);
    }

    pub fn embedPage(self: *NativeDocument, id: u32) !void {
        try self._document.freezeEmbedded(id);
    }

    /// Whether flush would change anything (embedded pages not yet frozen).
    pub fn hasPendingEmbeds(self: *NativeDocument) bool {
        for (self._document.embedded.items) |definition| if (definition.frozen == null) return true;
        return false;
    }

    pub fn flush(self: *NativeDocument) !void {
        try self._document.freezeEmbedded(null);
    }

    pub fn formFields(self: *NativeDocument, allocator: std.mem.Allocator) ![]pdf.forms.Field {
        return self._document.formFields(allocator);
    }

    /// `formFields` as JSON text, which JS parses far faster than it takes
    /// to build the same objects one property at a time through Node-API.
    /// Null when a string is not valid UTF-8 or a number is not finite;
    /// callers then use `formFields`, whose conversion handles both.
    pub fn formFieldsJson(self: *NativeDocument, allocator: std.mem.Allocator) !?[]const u8 {
        const fields = try self._document.formFields(allocator);
        var output: std.Io.Writer.Allocating = .init(allocator);
        return if (try pdf.forms.writeFieldsJson(&output.writer, fields)) output.written() else null;
    }

    /// True when a listed field has a widget without a usable normal
    /// appearance (`needsAppearance` in formFieldsJson), without building
    /// the listing's JSON.
    pub fn formNeedsAppearance(self: *NativeDocument) !bool {
        return self._document.formNeedsAppearance();
    }

    pub fn formHasXFA(self: *NativeDocument) !bool {
        return self._document.formHasXFA();
    }

    pub fn editForm(self: *NativeDocument, edit: pdf.forms.Edit) !void {
        try self._document.editForm(edit);
    }

    /// editForm on one field, returning that field's listing entry afterwards
    /// (null if the field is no longer listed).
    pub fn editFormField(self: *NativeDocument, allocator: std.mem.Allocator, edit: pdf.forms.Edit) !?pdf.forms.Field {
        try self._document.editForm(edit);
        return self._document.formFieldInfo(edit.reference, allocator);
    }

    /// One field's formFieldsJson entry (null once it is not a field).
    pub fn formFieldInfo(self: *NativeDocument, allocator: std.mem.Allocator, reference: @import("parser.zig").Ref) !?pdf.forms.Field {
        return self._document.formFieldInfo(reference, allocator);
    }

    pub fn createFormField(self: *NativeDocument, kind: pdf.forms.Kind, name: []const u8) !@import("parser.zig").Ref {
        return self._document.createFormField(kind, name);
    }

    pub fn removeFormField(self: *NativeDocument, field: @import("parser.zig").Ref) !void {
        try self._document.removeFormField(field);
    }

    pub fn flattenForm(self: *NativeDocument) !void {
        try self._document.flattenForm();
    }

    pub fn addCheckBoxWidget(self: *NativeDocument, field: @import("parser.zig").Ref, page: u32, options: pdf.checkbox_appearance.Options) !void {
        try self._document.addCheckBoxWidget(field, page, options);
    }

    pub fn updateCheckBoxAppearances(self: *NativeDocument, field: @import("parser.zig").Ref) !void {
        try self._document.updateCheckBoxAppearances(field);
    }

    pub fn addRadioWidget(self: *NativeDocument, field: @import("parser.zig").Ref, page: u32, options: pdf.checkbox_appearance.Options, option: []const u8) !void {
        try self._document.addRadioWidget(field, page, options, option);
    }

    pub fn updateRadioAppearances(self: *NativeDocument, field: @import("parser.zig").Ref) !void {
        try self._document.updateRadioAppearances(field);
    }

    pub fn addPushButtonWidget(self: *NativeDocument, field: @import("parser.zig").Ref, page: u32, options: pdf.checkbox_appearance.Options, layouts: pdf.text_appearance.ButtonLayout) !void {
        try self._document.addPushButtonWidget(field, page, options, layouts);
    }

    pub fn buttonCaptions(self: *NativeDocument, allocator: std.mem.Allocator, field: @import("parser.zig").Ref) ![]pdf.text_appearance.Captions {
        return self._document.buttonCaptions(field, allocator);
    }

    pub fn updatePushButtonAppearances(self: *NativeDocument, field: @import("parser.zig").Ref, layouts: []const pdf.text_appearance.ButtonLayout) !void {
        try self._document.updatePushButtonAppearances(field, layouts);
    }

    pub fn setFieldImage(self: *NativeDocument, field: @import("parser.zig").Ref, image: u32, alignment: i32) !void {
        try self._document.setFieldImage(field, image, alignment);
    }

    pub fn newTextWidgetInfo(self: *NativeDocument, field: @import("parser.zig").Ref, options: pdf.checkbox_appearance.Options) !pdf.text_appearance.Info {
        return self._document.newTextWidgetInfo(field, options);
    }

    pub fn textWidgetInfos(self: *NativeDocument, allocator: std.mem.Allocator, field: @import("parser.zig").Ref) ![]pdf.text_appearance.Info {
        return self._document.textWidgetInfos(field, allocator);
    }

    pub fn addTextWidget(self: *NativeDocument, field: @import("parser.zig").Ref, page: u32, options: pdf.checkbox_appearance.Options, layout: pdf.text_appearance.Layout) !void {
        try self._document.addTextWidget(field, page, options, layout);
    }

    pub fn updateTextAppearances(self: *NativeDocument, field: @import("parser.zig").Ref, layouts: []const pdf.text_appearance.Layout) !void {
        try self._document.updateTextAppearances(field, layouts);
    }

    /// See Document.updateStandardTextAppearances; `mode` 0 single line, 1
    /// multiline, 2 combed.
    pub fn updateStandardTextAppearances(self: *NativeDocument, field: @import("parser.zig").Ref, font: u32, metrics: u32, font_name: []const u8, text: []const u8, mode: u32, alignment: u32, max_length: ?f64) !bool {
        if (mode > 2) return error.InvalidTextAppearance;
        const count: ?u32 = if (max_length) |value| (if (value >= 0 and value <= std.math.maxInt(u32) and value == @floor(value)) @intFromFloat(value) else return false) else null;
        return self._document.updateStandardTextAppearances(field, .{ .id = font, .metrics = metrics, .name = font_name }, text, @enumFromInt(mode), alignment, count);
    }

    pub fn drawPage(self: *NativeDocument, id: u32, embedded: u32, options: pdf.ImageOptions) !void {
        try self._document.drawPage(id, embedded, options);
    }

    pub fn save(self: *NativeDocument, allocator: std.mem.Allocator) !Saved {
        try self._document.freezeEmbedded(null);
        return saved(try self._document.save(savedAllocator(allocator)));
    }

    /// Saves with compressed object streams and a cross-reference stream
    /// (pdf-lib's `useObjectStreams`), `objects_per_stream` objects per stream.
    pub fn saveObjectStreams(self: *NativeDocument, allocator: std.mem.Allocator, objects_per_stream: u32) !Saved {
        try self._document.freezeEmbedded(null);
        return saved(try self._document.saveWithOptions(savedAllocator(allocator), .{ .format = .object_streams, .objects_per_stream = objects_per_stream }));
    }

    /// Every save option: `format` 0 = auto, 1 = classic table, 2 = object
    /// streams; `compress_content` Flate-compresses drawn page content.
    pub fn saveWith(self: *NativeDocument, allocator: std.mem.Allocator, format: u32, objects_per_stream: u32, compress_content: bool) !Saved {
        try self._document.freezeEmbedded(null);
        const kind: pdf.Document.SaveFormat = switch (format) {
            0 => .auto,
            1 => .classic,
            2 => .object_streams,
            else => return error.InvalidSaveFormat,
        };
        return saved(try self._document.saveWithOptions(savedAllocator(allocator), .{ .format = kind, .objects_per_stream = objects_per_stream, .compress_content = compress_content }));
    }

    /// `useObjectStreams: false`: always a classic cross-reference table.
    pub fn saveClassic(self: *NativeDocument, allocator: std.mem.Allocator) !Saved {
        try self._document.freezeEmbedded(null);
        return saved(try self._document.saveWithOptions(savedAllocator(allocator), .{ .format = .classic }));
    }
};

comptime {
    napi.module(@This());
}
