const std = @import("std");
const Object = @import("objects.zig").Object;
const Allocator = std.mem.Allocator;

pub const max_decoded_size = 64 * 1024 * 1024;

pub fn compress(allocator: Allocator, workspace: Allocator, bytes: []const u8) ![]u8 {
    if (bytes.len <= small.limit) return small.zlib(allocator, bytes);
    return compressLevel(allocator, workspace, bytes, .default);
}

const small = @import("deflate_small.zig");

/// zlib at the fastest level: for regular data such as cross-reference rows.
pub fn compressFast(allocator: Allocator, workspace: Allocator, bytes: []const u8) ![]u8 {
    return compressLevel(allocator, workspace, bytes, .fastest);
}

fn compressLevel(allocator: Allocator, workspace: Allocator, bytes: []const u8, options: std.compress.flate.Compress.Options) ![]u8 {
    var output: std.Io.Writer.Allocating = .init(allocator);
    errdefer output.deinit();
    try output.ensureUnusedCapacity(64);
    // Both are initialized by the compressor: no safety fill.
    const window = (workspace.rawAlloc(std.compress.flate.max_window_len, .of(u8), @returnAddress()) orelse return error.OutOfMemory)[0..std.compress.flate.max_window_len];
    defer workspace.free(window);
    const compressor: *std.compress.flate.Compress = @ptrCast(@alignCast(workspace.rawAlloc(@sizeOf(std.compress.flate.Compress), .of(std.compress.flate.Compress), @returnAddress()) orelse return error.OutOfMemory));
    defer workspace.destroy(compressor);
    compressor.* = try .init(&output.writer, window, .zlib, options);
    try compressor.writer.writeAll(bytes);
    try compressor.finish();
    return output.toOwnedSlice();
}

pub fn resolve(allocator: Allocator, stream: Object, context: anytype) !Object {
    if (stream != .stream) return error.ExpectedStream;
    var result = stream;
    result.stream.dictionary = try allocator.dupe(@import("objects.zig").Entry, stream.stream.dictionary);
    for (result.stream.dictionary) |*entry| {
        if (std.mem.eql(u8, entry.key, "Filter") or std.mem.eql(u8, entry.key, "DecodeParms")) entry.value = try resolveParameter(allocator, context, entry.value, 0);
    }
    return result;
}

fn resolveParameter(allocator: Allocator, context: anytype, raw: Object, depth: usize) anyerror!Object {
    if (depth >= 32) return error.InvalidDecodeParameters;
    const value = try context.dereference(raw);
    if (value == .array) {
        const values = try allocator.alloc(Object, value.array.len);
        for (value.array, values) |item, *target| target.* = try resolveParameter(allocator, context, item, depth + 1);
        return .{ .array = values };
    }
    if (value == .dictionary) {
        const entries = try allocator.dupe(@import("objects.zig").Entry, value.dictionary);
        for (entries) |*entry| entry.value = try context.dereference(entry.value);
        return .{ .dictionary = entries };
    }
    return value;
}

pub fn decode(allocator: Allocator, stream: Object) ![]const u8 {
    return decodeWith(allocator, allocator, stream);
}

/// `decode` with the intermediate buffers (each filter's output, and the
/// inflater's as it grows) in `workspace`, freed before it returns. When
/// `allocator` is a long-lived arena, they would otherwise stay in it.
pub fn decodeWith(allocator: Allocator, workspace: Allocator, stream: Object) ![]const u8 {
    if (stream != .stream) return error.ExpectedStream;
    var data = stream.stream.data;
    if (data.len > max_decoded_size) return error.DecodedStreamTooLarge;
    const filter = stream.get("Filter") orelse return data;
    if (filter == .null) return data;
    const filters: []const Object = if (filter == .array) filter.array else &.{filter};
    const parameters = stream.get("DecodeParms") orelse Object.null;
    if (filters.len > 64) return error.TooManyStreamFilters;
    if (parameters == .array and parameters.array.len != filters.len) return error.InvalidDecodeParameters;
    var arena = @import("arena.zig").Arena.init(workspace);
    defer arena.deinit();
    const temporary = arena.allocator();
    var decoded_total: usize = 0;
    for (filters, 0..) |item, index| {
        if (item != .name) return error.InvalidStreamFilter;
        const params = if (parameters == .array) parameters.array[index] else parameters;
        if (named(item.name, "FlateDecode", "Fl")) {
            data = try inflate(temporary, data);
            data = try unpredict(temporary, data, params);
        } else if (named(item.name, "ASCIIHexDecode", "AHx")) {
            data = try asciiHex(temporary, data);
        } else if (named(item.name, "ASCII85Decode", "A85")) {
            data = try ascii85(temporary, data);
        } else if (named(item.name, "RunLengthDecode", "RL")) {
            data = try runLength(temporary, data);
        } else if (named(item.name, "LZWDecode", "LZW")) {
            const early_change = try parameter(params, "EarlyChange", 1);
            if (early_change > 1) return error.InvalidEarlyChange;
            data = try lzw(temporary, data, @intCast(early_change));
            data = try unpredict(temporary, data, params);
        } else return error.UnsupportedStreamFilter;
        if (data.len > 256 * 1024 * 1024 - decoded_total) return error.DecodedStreamTooLarge;
        decoded_total += data.len;
    }
    return allocator.dupe(u8, data);
}

fn inflate(allocator: Allocator, data: []const u8) ![]const u8 {
    // The direct decoder handles well-formed streams; whatever it rejects is
    // decoded by std's decoder, and what that rejects decoded partially.
    if (@import("inflate.zig").zlib(allocator, data, max_decoded_size)) |decoded| return decoded else |failure| {
        if (failure == error.OutOfMemory) return error.OutOfMemory;
    }
    var input = std.Io.Reader.fixed(data);
    var window: [std.compress.flate.max_window_len]u8 = undefined;
    var decompress = std.compress.flate.Decompress.init(&input, .zlib, &window);
    // Damaged streams decode as far as they go, and a wrong Adler-32
    // checksum is ignored: pdf-lib's decoder (a port of pdf.js's) does the
    // same, so objects stored before the damage in an object stream, often
    // the catalog, can still be read.
    var decoded: std.ArrayList(u8) = .empty;
    errdefer decoded.deinit(allocator);
    decompress.reader.appendRemaining(allocator, &decoded, .limited(max_decoded_size)) catch |failure| switch (failure) {
        error.StreamTooLong => return error.DecodedStreamTooLarge,
        // Damaged or truncated data: std's decoder keeps what it has
        // buffered, so decode again with the direct decoder, which stops
        // where the damage starts.
        error.ReadFailed => {
            decoded.clearAndFree(allocator);
            return @import("inflate.zig").zlibPartial(allocator, data, max_decoded_size);
        },
        else => return failure,
    };
    return decoded.toOwnedSlice(allocator);
}

fn named(value: []const u8, full: []const u8, abbreviation: []const u8) bool {
    return std.mem.eql(u8, value, full) or std.mem.eql(u8, value, abbreviation);
}

fn whitespace(byte: u8) bool {
    return byte == 0 or byte == 9 or byte == 10 or byte == 12 or byte == 13 or byte == 32;
}

fn append(allocator: Allocator, output: *std.ArrayList(u8), bytes: []const u8) !void {
    if (bytes.len > max_decoded_size - output.items.len) return error.DecodedStreamTooLarge;
    try output.appendSlice(allocator, bytes);
}

fn asciiHex(allocator: Allocator, bytes: []const u8) ![]const u8 {
    var output: std.ArrayList(u8) = .empty;
    var high: ?u8 = null;
    for (bytes) |byte| {
        if (byte == '>') break;
        if (whitespace(byte)) continue;
        const digit = std.fmt.charToDigit(byte, 16) catch return error.InvalidAsciiHex;
        if (high) |value| {
            try append(allocator, &output, &.{value * 16 + digit});
            high = null;
        } else high = digit;
    }
    if (high) |value| try append(allocator, &output, &.{value * 16});
    return output.items;
}

fn ascii85(allocator: Allocator, bytes: []const u8) ![]const u8 {
    var output: std.ArrayList(u8) = .empty;
    var value: u64 = 0;
    var digits: usize = 0;
    var position: usize = 0;
    while (position < bytes.len) {
        const byte = bytes[position];
        position += 1;
        if (whitespace(byte)) continue;
        if (byte == '~') {
            if (position == bytes.len or bytes[position] != '>') return error.InvalidAscii85;
            break;
        }
        if (byte == 'z') {
            if (digits != 0) return error.InvalidAscii85;
            try append(allocator, &output, &.{ 0, 0, 0, 0 });
            continue;
        }
        if (byte < '!' or byte > 'u') return error.InvalidAscii85;
        value = value * 85 + byte - '!';
        digits += 1;
        if (digits == 5) {
            if (value > std.math.maxInt(u32)) return error.InvalidAscii85;
            var group: [4]u8 = undefined;
            std.mem.writeInt(u32, &group, @intCast(value), .big);
            try append(allocator, &output, &group);
            digits = 0;
            value = 0;
        }
    }
    if (digits == 1) return error.InvalidAscii85;
    if (digits > 1) {
        for (digits..5) |_| value = value * 85 + 84;
        if (value > std.math.maxInt(u32)) return error.InvalidAscii85;
        var group: [4]u8 = undefined;
        std.mem.writeInt(u32, &group, @intCast(value), .big);
        try append(allocator, &output, group[0 .. digits - 1]);
    }
    return output.items;
}

fn runLength(allocator: Allocator, bytes: []const u8) ![]const u8 {
    var output: std.ArrayList(u8) = .empty;
    var position: usize = 0;
    while (position < bytes.len) {
        const control = bytes[position];
        position += 1;
        if (control == 128) break;
        if (control < 128) {
            const count = @as(usize, control) + 1;
            if (count > bytes.len - position) return error.InvalidRunLength;
            try append(allocator, &output, bytes[position..][0..count]);
            position += count;
        } else {
            if (position == bytes.len) return error.InvalidRunLength;
            var repeated: [128]u8 = undefined;
            @memset(&repeated, bytes[position]);
            position += 1;
            try append(allocator, &output, repeated[0 .. 257 - @as(usize, control)]);
        }
    }
    return output.items;
}

const BitReader = struct {
    bytes: []const u8,
    position: usize = 0,

    fn read(self: *BitReader, width: u4) ?u16 {
        if (width > self.bytes.len * 8 - self.position) return null;
        var value: u16 = 0;
        for (0..width) |_| {
            value = (value << 1) | ((self.bytes[self.position / 8] >> @as(u3, @intCast(7 - self.position % 8))) & 1);
            self.position += 1;
        }
        return value;
    }
};

fn lzw(allocator: Allocator, bytes: []const u8, early_change: u1) ![]const u8 {
    var reader = BitReader{ .bytes = bytes };
    var prefix: [4096]u16 = undefined;
    var suffix: [4096]u8 = undefined;
    var reversed: [4096]u8 = undefined;
    var output: std.ArrayList(u8) = .empty;
    var next: u16 = 258;
    var width: u4 = 9;
    var previous: ?u16 = null;
    var first: u8 = 0;
    while (true) {
        const code = reader.read(width) orelse return error.TruncatedLzwStream;
        if (code == 257) break;
        if (code == 256) {
            next = 258;
            width = 9;
            previous = null;
            continue;
        }
        var current = code;
        var length: usize = 0;
        if (current == next and previous != null) {
            reversed[0] = first;
            length = 1;
            current = previous.?;
        } else if (current >= next) return error.InvalidLzwCode;
        while (current >= 256) {
            if (current < 258 or current >= next or length >= reversed.len - 1) return error.InvalidLzwCode;
            reversed[length] = suffix[current];
            length += 1;
            current = prefix[current];
        }
        first = @intCast(current);
        reversed[length] = first;
        length += 1;
        if (length > max_decoded_size - output.items.len) return error.DecodedStreamTooLarge;
        try output.ensureUnusedCapacity(allocator, length);
        var remaining = length;
        while (remaining > 0) {
            remaining -= 1;
            output.appendAssumeCapacity(reversed[remaining]);
        }
        if (previous) |last| {
            if (next < 4096) {
                prefix[next] = last;
                suffix[next] = first;
                next += 1;
                if (width < 12 and next + @as(u16, early_change) == @as(u16, 1) << width) width += 1;
            }
        }
        previous = code;
    }
    return output.items;
}

fn parameter(dictionary: Object, name: []const u8, default: usize) !usize {
    if (dictionary == .null) return default;
    if (dictionary != .dictionary) return error.InvalidDecodeParameters;
    return if (dictionary.get(name)) |value| value.unsigned() else default;
}

pub fn unpredict(allocator: Allocator, data: []const u8, parameters: Object) ![]const u8 {
    const predictor = try parameter(parameters, "Predictor", 1);
    if (predictor == 1) return data;
    const colors = try parameter(parameters, "Colors", 1);
    const bits = try parameter(parameters, "BitsPerComponent", 8);
    const columns = try parameter(parameters, "Columns", 1);
    if (colors == 0 or columns == 0 or (bits != 1 and bits != 2 and bits != 4 and bits != 8 and bits != 16)) return error.InvalidPredictor;
    const pixel_bits = std.math.mul(usize, colors, bits) catch return error.InvalidPredictor;
    const row_bits = std.math.mul(usize, pixel_bits, columns) catch return error.InvalidPredictor;
    if (row_bits > max_decoded_size * 8) return error.InvalidPredictor;
    const row_size = (row_bits + 7) / 8;
    const pixel_size = (pixel_bits + 7) / 8;
    if (predictor == 2) {
        if (data.len % row_size != 0) return error.InvalidPredictorData;
        const output = try allocator.dupe(u8, data);
        var row: usize = 0;
        while (row < output.len) : (row += row_size) {
            const samples = output[row..][0..row_size];
            for (colors..columns * colors) |index| {
                const value = @as(u32, readSample(samples, index, bits)) + readSample(samples, index - colors, bits);
                writeSample(samples, index, bits, @truncate(value));
            }
        }
        return output;
    }
    if (predictor < 10 or predictor > 15) return error.UnsupportedPredictor;
    if (data.len % (row_size + 1) != 0) return error.InvalidPredictorData;
    const rows = data.len / (row_size + 1);
    // Every byte is written below: no safety fill.
    const output_size = rows * row_size;
    const output: []u8 = if (output_size == 0) &.{} else (allocator.rawAlloc(output_size, .of(u8), @returnAddress()) orelse return error.OutOfMemory)[0..output_size];
    // Rows of up to eight bytes (cross-reference streams) with the None or
    // Up filter, the usual case, add a whole row at once (bytewise, in a
    // word: the low seven bits of each byte, then the top bit).
    const fast_rows = switch (row_size) {
        inline 1...8 => |size| upRows(size, data, output, rows),
        else => 0,
    };
    for (fast_rows..rows) |row| {
        const input = data[row * (row_size + 1) ..][0 .. row_size + 1];
        const samples = input[1..];
        const target = output[row * row_size ..][0..row_size];
        const previous: ?[]const u8 = if (row > 0) output[(row - 1) * row_size ..][0..row_size] else null;
        const lead = @min(pixel_size, row_size);
        switch (input[0]) {
            0 => @memcpy(target, samples),
            1 => {
                @memcpy(target[0..lead], samples[0..lead]);
                for (lead..row_size) |column| target[column] = samples[column] +% target[column - pixel_size];
            },
            2 => if (previous) |up| {
                for (target, samples, up) |*byte, sample, above| byte.* = sample +% above;
            } else @memcpy(target, samples),
            3 => {
                for (0..lead) |column| target[column] = samples[column] +% if (previous) |up| up[column] / 2 else 0;
                for (lead..row_size) |column| {
                    const above: u16 = if (previous) |up| up[column] else 0;
                    target[column] = samples[column] +% @as(u8, @intCast((@as(u16, target[column - pixel_size]) + above) / 2));
                }
            },
            4 => {
                for (0..lead) |column| target[column] = samples[column] +% if (previous) |up| paeth(0, up[column], 0) else 0;
                for (lead..row_size) |column| {
                    const left = target[column - pixel_size];
                    target[column] = samples[column] +% if (previous) |up| paeth(left, up[column], up[column - pixel_size]) else left;
                }
            },
            else => return error.InvalidPredictorData,
        }
    }
    return output;
}

/// Reconstructs leading None and Up rows of `size` bytes a word at a time
/// (bytewise sums: the low seven bits of each byte, then the top bit);
/// returns how many rows it did.
fn upRows(comptime size: usize, data: []const u8, output: []u8, rows: usize) usize {
    const low: u64 = 0x7f7f7f7f7f7f7f7f;
    var above: u64 = 0;
    var row: usize = 0;
    while (row < rows) : (row += 1) {
        const input = data[row * (size + 1) ..][0 .. size + 1];
        if (input[0] != 0 and input[0] != 2) break;
        var word: [8]u8 = @splat(0);
        word[0..size].* = input[1..].*;
        const samples = std.mem.readInt(u64, &word, .little);
        const value = if (input[0] == 0) samples else ((samples & low) +% (above & low)) ^ ((samples ^ above) & ~low);
        std.mem.writeInt(u64, &word, value, .little);
        output[row * size ..][0..size].* = word[0..size].*;
        above = value;
    }
    return row;
}

fn readSample(row: []const u8, index: usize, bits: usize) u16 {
    if (bits == 16) return std.mem.readInt(u16, row[index * 2 ..][0..2], .big);
    if (bits == 8) return row[index];
    const shift: u3 = @intCast(8 - bits - index * bits % 8);
    return (row[index * bits / 8] >> shift) & @as(u8, @intCast((@as(u16, 1) << @as(u4, @intCast(bits))) - 1));
}

fn writeSample(row: []u8, index: usize, bits: usize, value: u16) void {
    if (bits == 16) return std.mem.writeInt(u16, row[index * 2 ..][0..2], value, .big);
    if (bits == 8) {
        row[index] = @truncate(value);
        return;
    }
    const shift: u3 = @intCast(8 - bits - index * bits % 8);
    const mask: u8 = @intCast((@as(u16, 1) << @as(u4, @intCast(bits))) - 1);
    const byte = &row[index * bits / 8];
    byte.* = (byte.* & ~(mask << shift)) | ((@as(u8, @truncate(value)) & mask) << shift);
}

fn paeth(left: u8, up: u8, upper_left: u8) u8 {
    const prediction = @as(i32, left) + up - upper_left;
    const left_distance = @abs(prediction - left);
    const up_distance = @abs(prediction - up);
    const corner_distance = @abs(prediction - upper_left);
    if (left_distance <= up_distance and left_distance <= corner_distance) return left;
    return if (up_distance <= corner_distance) up else upper_left;
}

test "PNG predictors reconstruct rows with independent filters" {
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    var parameters = Object{ .dictionary = try arena.allocator().dupe(@import("objects.zig").Entry, &.{
        .{ .key = "Predictor", .value = .{ .integer = 15 } },
        .{ .key = "Columns", .value = .{ .integer = 3 } },
    }) };
    const decoded = try unpredict(arena.allocator(), &.{ 1, 10, 10, 10, 2, 5, 5, 5, 3, 13, 17, 17, 4, 2, 2, 2 }, parameters);
    try std.testing.expectEqualSlices(u8, &.{ 10, 20, 30, 15, 25, 35, 20, 39, 54, 22, 41, 56 }, decoded);
    parameters.dictionary[0].value = .{ .integer = 2 };
    try std.testing.expectEqualSlices(u8, &.{ 10, 20, 30 }, try unpredict(arena.allocator(), &.{ 10, 10, 10 }, parameters));
}

test "stream encodings handle terminators partial groups repeats and LZW next-code sequences" {
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    const allocator = arena.allocator();
    try std.testing.expectEqualSlices(u8, &.{ 0x61, 0x62, 0x30 }, try asciiHex(allocator, "61\x0062\t3>ignored"));
    try std.testing.expectEqualSlices(u8, "Hello, world!", try ascii85(allocator, "87cURD_*#TDfTZ)+T~>ignored"));
    try std.testing.expectEqualSlices(u8, &.{ 0, 0, 0, 0, 0, 0 }, try ascii85(allocator, "z\n!!!~>"));
    try std.testing.expectEqualSlices(u8, "ABCCC", try runLength(allocator, &.{ 1, 'A', 'B', 254, 'C', 128, 99 }));
    try std.testing.expectEqualSlices(u8, "AAAAAA", try lzw(allocator, &.{ 128, 16, 96, 80, 56, 8 }, 1));
    try std.testing.expectEqualSlices(u8, "-----A---B", try lzw(allocator, &.{ 0x80, 0x0b, 0x60, 0x50, 0x22, 0x0c, 0x0c, 0x85, 0x01 }, 1));
    try std.testing.expectError(error.InvalidAsciiHex, asciiHex(allocator, "0g>"));
    try std.testing.expectError(error.InvalidAscii85, ascii85(allocator, "uuuuu~>"));
    try std.testing.expectError(error.InvalidRunLength, runLength(allocator, &.{ 2, 1 }));
    try std.testing.expectError(error.TruncatedLzwStream, lzw(allocator, "", 0));
    try std.testing.expectError(error.InvalidLzwCode, lzw(allocator, &.{ 128, 64, 160, 32 }, 1));
}

test "TIFF predictors preserve packed padding and reconstruct big-endian samples" {
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    const allocator = arena.allocator();
    const parameters = Object{ .dictionary = try allocator.dupe(@import("objects.zig").Entry, &.{
        .{ .key = "Predictor", .value = .{ .integer = 2 } },
        .{ .key = "Columns", .value = .{ .integer = 3 } },
        .{ .key = "BitsPerComponent", .value = .{ .integer = 4 } },
    }) };
    try std.testing.expectEqualSlices(u8, &.{ 0x35, 0x9f }, try unpredict(allocator, &.{ 0x32, 0x4f }, parameters));
    parameters.dictionary[2].value = .{ .integer = 16 };
    try std.testing.expectEqualSlices(u8, &.{ 0xff, 0xff, 0, 0, 0, 2 }, try unpredict(allocator, &.{ 0xff, 0xff, 0, 1, 0, 2 }, parameters));
}

test "filter chains release all intermediate allocations on every failure" {
    var backing = std.testing.FailingAllocator.init(std.testing.allocator, .{ .resize_fail_index = 0 });
    try std.testing.checkAllAllocationFailures(backing.allocator(), exerciseFilters, .{});
}

test "native stream compression releases output and workspace on allocation failure" {
    var backing = std.testing.FailingAllocator.init(std.testing.allocator, .{ .resize_fail_index = 0 });
    try std.testing.checkAllAllocationFailures(backing.allocator(), exerciseCompression, .{});
}

fn exerciseCompression(allocator: Allocator) !void {
    const payloads = [_][]const u8{ "", "\x00\xffendstream\r\n\x00", "abcabcabcabcabcabcabcabcabcabcabcabc" };
    for (payloads) |bytes| {
        const compressed = compress(allocator, allocator, bytes) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
        defer allocator.free(compressed);
        var arena = @import("arena.zig").Arena.init(allocator);
        defer arena.deinit();
        const dictionary = [_]@import("objects.zig").Entry{.{ .key = "Filter", .value = .{ .name = "FlateDecode" } }};
        const decoded = try decode(arena.allocator(), .{ .stream = .{ .dictionary = @constCast(&dictionary), .data = compressed } });
        try std.testing.expectEqualSlices(u8, bytes, decoded);
    }
}

fn exerciseFilters(allocator: Allocator) !void {
    var arena = @import("arena.zig").Arena.init(allocator);
    defer arena.deinit();
    const temporary = arena.allocator();
    const entries = try temporary.dupe(@import("objects.zig").Entry, &.{
        .{ .key = "Filter", .value = .{ .array = try temporary.dupe(Object, &.{ .{ .name = "ASCIIHexDecode" }, .{ .name = "RunLengthDecode" } }) } },
    });
    const result = try decode(temporary, .{ .stream = .{ .dictionary = entries, .data = "02414243fe4480>" } });
    try std.testing.expectEqualSlices(u8, "ABCDDD", result);
    _ = try ascii85(temporary, "87cURD_*#TDfTZ)+T~>");
    _ = try lzw(temporary, &.{ 128, 16, 96, 80, 56, 8 }, 1);
    const parameters = Object{ .dictionary = try temporary.dupe(@import("objects.zig").Entry, &.{
        .{ .key = "Predictor", .value = .{ .integer = 2 } },
        .{ .key = "Columns", .value = .{ .integer = 3 } },
        .{ .key = "BitsPerComponent", .value = .{ .integer = 4 } },
    }) };
    _ = try unpredict(temporary, &.{ 0x32, 0x4f }, parameters);
}

test "PNG None and Up rows of up to eight bytes match bytewise reconstruction" {
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    var prng = std.Random.DefaultPrng.init(5);
    const random = prng.random();
    for (1..11) |columns| {
        var parameters_entries = [_]@import("objects.zig").Entry{ .{ .key = "Predictor", .value = .{ .integer = 12 } }, .{ .key = "Columns", .value = .{ .integer = @intCast(columns) } } };
        const parameters = Object{ .dictionary = &parameters_entries };
        var data: [40 * 11]u8 = undefined;
        const rows = 40;
        const input = data[0 .. rows * (columns + 1)];
        random.bytes(input);
        for (0..rows) |row| {
            // Mostly None and Up, then a Sub or Average row midway.
            input[row * (columns + 1)] = if (row == 30) 3 else if (row == 20) 1 else random.uintLessThan(u8, 3) & 2;
        }
        const output = try unpredict(arena.allocator(), input, parameters);
        var expected: [40 * 10]u8 = undefined;
        for (0..rows) |row| {
            const samples = input[row * (columns + 1) + 1 ..][0..columns];
            const target = expected[row * columns ..][0..columns];
            for (target, samples, 0..) |*byte, sample, column| {
                const up: u8 = if (row > 0) expected[(row - 1) * columns + column] else 0;
                const left: u8 = if (column > 0) target[column - 1] else 0;
                byte.* = switch (input[row * (columns + 1)]) {
                    0 => sample,
                    1 => sample +% left,
                    2 => sample +% up,
                    3 => sample +% @as(u8, @intCast((@as(u16, left) + up) / 2)),
                    else => unreachable,
                };
            }
        }
        try std.testing.expectEqualSlices(u8, expected[0 .. rows * columns], output);
    }
}
