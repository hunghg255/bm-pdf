const std = @import("std");
const Allocator = std.mem.Allocator;

pub const names = [_][]const u8{
    "Courier",     "Courier-Bold",   "Courier-Oblique",   "Courier-BoldOblique",
    "Helvetica",   "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique",
    "Times-Roman", "Times-Bold",     "Times-Italic",      "Times-BoldItalic",
    "Symbol",      "ZapfDingbats",
};

fn decodedSize(comptime encoded: []const u8) usize {
    return std.base64.standard.Decoder.calcSizeForSlice(std.mem.trim(u8, encoded, "\r\n ")) catch @compileError("Invalid standard-font data");
}

fn decode(comptime encoded: []const u8) [decodedSize(encoded)]u8 {
    @setEvalBranchQuota(2000000);
    const text = std.mem.trim(u8, encoded, "\r\n ");
    const size = std.base64.standard.Decoder.calcSizeForSlice(text) catch @compileError("Invalid standard-font data");
    var bytes: [size]u8 = undefined;
    std.base64.standard.Decoder.decode(&bytes, text) catch @compileError("Invalid standard-font data");
    return bytes;
}

const metrics = block: {
    var values: [names.len][]const u8 = undefined;
    for (names, 0..) |name, index| values[index] = &decode(@embedFile("font-data/" ++ name ++ ".b64"));
    break :block values;
};
const encodings = [_][]const u8{
    &decode(@embedFile("font-data/encoding-WinAnsi.b64")),
    &decode(@embedFile("font-data/encoding-Symbol.b64")),
    &decode(@embedFile("font-data/encoding-ZapfDingbats.b64")),
};

fn fontData(font: u32) ![]const u8 {
    if (font >= names.len) return error.InvalidFont;
    return metrics[font];
}

fn encodingData(font: u32) ![]const u8 {
    _ = try fontData(font);
    return encodings[if (font < 12) 0 else font - 11];
}

pub fn encodePoint(font: u32, point: u21) !u8 {
    const data = try encodingData(font);
    var start: usize = 0;
    var end: usize = std.mem.readInt(u16, data[0..2], .little);
    while (start < end) {
        const middle = start + (end - start) / 2;
        const offset = 2 + middle * 5;
        const candidate = std.mem.readInt(u32, data[offset..][0..4], .little);
        if (candidate == point) return data[offset + 4];
        if (candidate < point) start = middle + 1 else end = middle;
    }
    return if (font < 12) error.CharacterNotInWinAnsi else if (font == 12) error.CharacterNotInSymbol else error.CharacterNotInZapfDingbats;
}

pub fn characterSet(allocator: Allocator, font: u32) ![]u32 {
    const data = try encodingData(font);
    const count = std.mem.readInt(u16, data[0..2], .little);
    const points = try allocator.alloc(u32, count);
    for (points, 0..) |*point, index| point.* = std.mem.readInt(u32, data[2 + index * 5 ..][0..4], .little);
    return points;
}

pub fn writeEncoded(writer: *std.Io.Writer, font: u32, text: []const u8) !void {
    _ = try fontData(font);
    var iterator = (try std.unicode.Utf8View.init(text)).iterator();
    try writer.writeByte('<');
    while (iterator.nextCodepoint()) |point| try writer.print("{X:0>2}", .{try encodePoint(font, point)});
    try writer.writeByte('>');
}

pub fn encodeHex(allocator: Allocator, font: u32, text: []const u8) ![]u8 {
    var output: std.Io.Writer.Allocating = .init(allocator);
    defer output.deinit();
    try writeEncoded(&output.writer, font, text);
    const bytes = output.written();
    return allocator.dupe(u8, bytes[1 .. bytes.len - 1]);
}

fn kerning(data: []const u8, left: u8, right: u8) i16 {
    const key = (@as(u16, left) << 8) | right;
    var start: usize = 0;
    var end: usize = std.mem.readInt(u16, data[518..520], .little);
    while (start < end) {
        const middle = start + (end - start) / 2;
        const offset = 520 + middle * 4;
        const candidate = std.mem.readInt(u16, data[offset..][0..2], .little);
        if (candidate == key) return std.mem.readInt(i16, data[offset + 2 ..][0..2], .little);
        if (candidate < key) start = middle + 1 else end = middle;
    }
    return 0;
}

pub fn width(font: u32, text: []const u8, size: f64) !f64 {
    if (!std.math.isFinite(size)) return error.NonFiniteNumber;
    const data = try fontData(font);
    var iterator = (try std.unicode.Utf8View.init(text)).iterator();
    var total: f64 = 0;
    var previous: ?u8 = null;
    while (iterator.nextCodepoint()) |point| {
        const code = try encodePoint(font, point);
        total += @floatFromInt(std.mem.readInt(u16, data[6 + @as(usize, code) * 2 ..][0..2], .little));
        if (previous) |left| total += @floatFromInt(kerning(data, left, code));
        previous = code;
    }
    const result = total * (size / 1000);
    if (!std.math.isFinite(result)) return error.NonFiniteNumber;
    return result;
}

pub fn height(font: u32, size: f64, descender: bool) !f64 {
    if (!std.math.isFinite(size)) return error.NonFiniteNumber;
    const data = try fontData(font);
    const top: f64 = @floatFromInt(std.mem.readInt(i16, data[0..2], .little));
    const bottom: f64 = @floatFromInt(std.mem.readInt(i16, data[2..4], .little));
    const descent: f64 = if (descender) 0 else @floatFromInt(std.mem.readInt(i16, data[4..6], .little));
    const result = ((top - bottom + descent) / 1000) * size;
    if (!std.math.isFinite(result)) return error.NonFiniteNumber;
    return result;
}

pub fn sizeAtHeight(font: u32, requested: f64) !f64 {
    if (!std.math.isFinite(requested)) return error.NonFiniteNumber;
    const data = try fontData(font);
    const top: f64 = @floatFromInt(std.mem.readInt(i16, data[0..2], .little));
    const bottom: f64 = @floatFromInt(std.mem.readInt(i16, data[2..4], .little));
    const result = (1000 * requested) / (top - bottom);
    if (!std.math.isFinite(result)) return error.NonFiniteNumber;
    return result;
}

pub const Layout = struct {
    text: []u8,
    lines: [][]const u8,

    pub fn deinit(self: Layout, allocator: Allocator) void {
        allocator.free(self.lines);
        allocator.free(self.text);
    }
};

pub fn cleanText(allocator: Allocator, text: []const u8) ![]u8 {
    var output: std.Io.Writer.Allocating = .init(allocator);
    defer output.deinit();
    var position: usize = 0;
    while (position < text.len) {
        const length = try std.unicode.utf8ByteSequenceLength(text[position]);
        if (length > text.len - position) return error.InvalidUtf8;
        const bytes = text[position..][0..length];
        const point = try std.unicode.utf8Decode(bytes);
        switch (point) {
            9, 0x85, 0x2028, 0x2029 => try output.writer.writeAll("    "),
            8, 11 => {},
            else => try output.writer.writeAll(bytes),
        }
        position += length;
    }
    return output.toOwnedSlice();
}

pub fn layout(allocator: Allocator, font: u32, text: []const u8, size: f64, maximum: ?f64, breaks: []const []const u8) !Layout {
    _ = try fontData(font);
    const cleaned = try cleanText(allocator, text);
    errdefer allocator.free(cleaned);
    var lines: std.ArrayList([]const u8) = .empty;
    errdefer lines.deinit(allocator);
    if (maximum) |limit| {
        if (!std.math.isFinite(limit)) return error.NonFiniteNumber;
        for (breaks) |rule| {
            if (rule.len == 1 and std.mem.indexOfScalar(u8, "\n\r\x0b\x0c", rule[0]) != null) return error.InvalidWordBreak;
        }
        var position: usize = 0;
        var line_start: usize = 0;
        var line_end: usize = 0;
        var line_width: f64 = 0;
        while (position < cleaned.len) {
            if (std.mem.indexOfScalar(u8, "\n\r\x0c", cleaned[position]) != null) {
                if (line_end > line_start) try lines.append(allocator, cleaned[line_start..line_end]);
                position += 1;
                line_start = position;
                line_end = position;
                line_width = 0;
                continue;
            }
            const word_start = position;
            var cursor = position;
            while (cursor < cleaned.len and cleaned[cursor] != 10 and cleaned[cursor] != 13) {
                var matched = false;
                for (breaks) |rule| {
                    if (rule.len == 0) {
                        cursor += try std.unicode.utf8ByteSequenceLength(cleaned[cursor]);
                        matched = true;
                        break;
                    }
                    if (std.mem.startsWith(u8, cleaned[cursor..], rule)) {
                        cursor += rule.len;
                        matched = true;
                        break;
                    }
                }
                if (matched) break;
                cursor += try std.unicode.utf8ByteSequenceLength(cleaned[cursor]);
            }
            const measured = try width(font, cleaned[word_start..cursor], size);
            if (line_width + measured > limit) {
                if (line_end > line_start) try lines.append(allocator, cleaned[line_start..line_end]);
                line_start = word_start;
                line_width = 0;
            }
            line_end = cursor;
            line_width += measured;
            position = cursor;
        }
        if (line_end > line_start) try lines.append(allocator, cleaned[line_start..line_end]);
    } else {
        var start: usize = 0;
        for (cleaned, 0..) |byte, index| {
            if (std.mem.indexOfScalar(u8, "\n\r\x0c", byte) != null) {
                try lines.append(allocator, cleaned[start..index]);
                start = index + 1;
            }
        }
        try lines.append(allocator, cleaned[start..]);
    }
    return .{ .text = cleaned, .lines = try lines.toOwnedSlice(allocator) };
}

test "standard font data has consistent sizes and sorted encoding/kerning records" {
    for (metrics) |data| {
        try std.testing.expectEqual(@as(usize, 520) + std.mem.readInt(u16, data[518..520], .little) * 4, data.len);
        var previous: ?u16 = null;
        var position: usize = 520;
        while (position < data.len) : (position += 4) {
            const key = std.mem.readInt(u16, data[position..][0..2], .little);
            if (previous) |value| try std.testing.expect(key > value);
            previous = key;
        }
    }
    for (encodings) |data| {
        try std.testing.expectEqual(@as(usize, 2) + std.mem.readInt(u16, data[0..2], .little) * 5, data.len);
        var previous: ?u32 = null;
        var position: usize = 2;
        while (position < data.len) : (position += 5) {
            const point = std.mem.readInt(u32, data[position..][0..4], .little);
            if (previous) |value| try std.testing.expect(point > value);
            previous = point;
        }
    }
}

test "font encoding and layout release every allocation on failure" {
    var backing = std.testing.FailingAllocator.init(std.testing.allocator, .{ .resize_fail_index = 0 });
    try std.testing.checkAllAllocationFailures(backing.allocator(), exerciseAllocations, .{});
}

fn exerciseAllocations(allocator: Allocator) !void {
    const points = try characterSet(allocator, 12);
    defer allocator.free(points);
    const encoded = encodeHex(allocator, 12, "\xce\xb1\xce\xb2\xce\xb3") catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer allocator.free(encoded);
    try std.testing.expectEqualStrings("616267", encoded);
    const result = layout(allocator, 4, "AVATAR To Wa\nhello\tworld -- native wrapping", 18, 80, &.{ " ", "--" }) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer result.deinit(allocator);
    try std.testing.expect(result.lines.len >= 3);
}
