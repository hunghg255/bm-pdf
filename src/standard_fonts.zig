const std = @import("std");
const unaligned = @import("unaligned.zig");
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

/// Encoded byte for each ASCII code point, per encoding (-1: not encoded).
const ascii_codes = block: {
    @setEvalBranchQuota(1000000);
    var tables: [encodings.len][128]i16 = undefined;
    for (encodings, 0..) |data, index| {
        tables[index] = @splat(-1);
        const count = std.mem.readInt(u16, data[0..2], .little);
        for (0..count) |entry| {
            const point = std.mem.readInt(u32, data[2 + entry * 5 ..][0..4], .little);
            if (point < 128) tables[index][point] = data[2 + entry * 5 + 4];
        }
    }
    break :block tables;
};

/// Where each left glyph's kerning pairs start in the sorted pair table
/// (`kerning_starts[font][left]..kerning_starts[font][left + 1]`).
const kerning_starts = block: {
    @setEvalBranchQuota(10000000);
    var tables: [names.len][257]u16 = undefined;
    for (metrics, 0..) |data, font| {
        const count = std.mem.readInt(u16, data[518..520], .little);
        var entry: usize = 0;
        for (0..257) |left| {
            while (entry < count and std.mem.readInt(u16, data[520 + entry * 4 ..][0..2], .little) >> 8 < left) entry += 1;
            tables[font][left] = entry;
        }
    }
    break :block tables;
};

/// Width in font units of each ASCII code point per font (0xFFFF: not
/// encodable), and for each left ASCII code point the right ones that have a
/// kerning pair, so ASCII text is measured without table searches.
const ascii_widths = block: {
    @setEvalBranchQuota(1000000);
    var tables: [names.len][128]u16 = undefined;
    for (metrics, 0..) |data, font| {
        const codes = ascii_codes[if (font < 12) 0 else font - 11];
        for (0..128) |point| {
            tables[font][point] = if (codes[point] < 0) 0xFFFF else std.mem.readInt(u16, data[6 + @as(usize, @intCast(codes[point])) * 2 ..][0..2], .little);
        }
    }
    break :block tables;
};
/// Each ASCII code point's code as two hex digits per encoding (zeros: not
/// encodable).
const ascii_hex = block: {
    @setEvalBranchQuota(100000);
    var tables: [encodings.len][128][2]u8 = undefined;
    for (ascii_codes, 0..) |codes, index| {
        for (codes, 0..) |code, point| {
            tables[index][point] = if (code < 0) .{ 0, 0 } else .{ "0123456789ABCDEF"[@as(u8, @intCast(code)) >> 4], "0123456789ABCDEF"[@as(u8, @intCast(code)) & 15] };
        }
    }
    break :block tables;
};

/// Whether each encoding writes printable ASCII (0x20-0x7E) as itself.
const printable_identity = block: {
    var flags: [encodings.len]bool = undefined;
    for (ascii_codes, 0..) |codes, index| {
        flags[index] = true;
        for (0x20..0x7f) |point| {
            if (codes[point] != point) flags[index] = false;
        }
    }
    break :block flags;
};

const Bytes16 = @Vector(16, u8);

/// Uppercase hex digits of nibbles.
inline fn hexDigits(nibbles: Bytes16) Bytes16 {
    const letters = @select(u8, nibbles > @as(Bytes16, @splat(9)), @as(Bytes16, @splat(7)), @as(Bytes16, @splat(0)));
    return nibbles + @as(Bytes16, @splat('0')) + letters;
}

/// Pairs the high and low digits of 16 bytes.
const interleave_digits = block: {
    var mask: [32]i32 = undefined;
    for (0..16) |index| {
        mask[2 * index] = index;
        mask[2 * index + 1] = ~@as(i32, index);
    }
    break :block mask;
};

/// `ascii_kerned` split into two 64-bit words per left code point: a
/// variable shift of a u128 takes several instructions.
const ascii_kerned_words = block: {
    @setEvalBranchQuota(100000);
    var tables: [names.len][128][2]u64 = undefined;
    for (ascii_kerned, 0..) |font_table, font| {
        for (font_table, 0..) |bits, left| tables[font][left] = .{ @truncate(bits), @truncate(bits >> 64) };
        // Measuring starts from code point 0 as "no previous character".
        if (ascii_widths[font][0] != 0xFFFF or font_table[0] != 0) @compileError("code point 0 is encodable");
    }
    break :block tables;
};

const ascii_kerned = block: {
    @setEvalBranchQuota(10000000);
    var tables: [names.len][128]u128 = undefined;
    for (metrics, 0..) |data, font| {
        const codes = ascii_codes[if (font < 12) 0 else font - 11];
        var code_points: [256]i16 = @splat(-1);
        for (0..128) |point| {
            if (codes[point] >= 0) code_points[@intCast(codes[point])] = point;
        }
        tables[font] = @splat(0);
        const count = std.mem.readInt(u16, data[518..520], .little);
        for (0..count) |entry| {
            const key = std.mem.readInt(u16, data[520 + entry * 4 ..][0..2], .little);
            const left = code_points[key >> 8];
            const right = code_points[key & 0xFF];
            if (left >= 0 and right >= 0) tables[font][@intCast(left)] |= @as(u128, 1) << @intCast(right);
        }
    }
    break :block tables;
};

/// Width of ASCII text in font units, or null if a character is not encoded.
inline fn asciiUnits(font: u32, data: []const u8, text: []const u8) ?i64 {
    const widths = &ascii_widths[font];
    const kerned = &ascii_kerned_words[font];
    const codes = &ascii_codes[if (font < 12) 0 else font - 11];
    var total: i64 = 0;
    // 0xFF: no previous character (the first one).
    var previous: u8 = 0xFF;
    for (text) |byte| {
        const advance = widths[byte];
        if (advance == 0xFFFF) return null;
        total += advance;
        if (previous != 0xFF and (kerned[previous][byte >> 6] >> @truncate(byte)) & 1 != 0)
            total += kerning(font, data, @intCast(codes[previous]), @intCast(codes[byte]));
        previous = byte;
    }
    return total;
}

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
    if (point < 128) {
        const code = ascii_codes[if (font < 12) 0 else font - 11][point];
        if (code >= 0) return @intCast(code);
    }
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

fn isAscii(text: []const u8) bool {
    const Vector = @Vector(16, u8);
    var index: usize = 0;
    while (index + 16 <= text.len) : (index += 16) {
        const chunk: Vector = text[index..][0..16].*;
        if (@reduce(.Or, chunk) >= 0x80) return false;
    }
    for (text[index..]) |byte| if (byte >= 0x80) return false;
    return true;
}

/// ASCII without backspace (8), tab (9) or vertical tab (11).
fn isPlainAscii(text: []const u8) bool {
    const Vector = @Vector(16, u8);
    var index: usize = 0;
    while (index + 16 <= text.len) : (index += 16) {
        const chunk: Vector = text[index..][0..16].*;
        const special = (chunk >= @as(Vector, @splat(0x80))) | (chunk == @as(Vector, @splat(8))) | (chunk == @as(Vector, @splat(9))) | (chunk == @as(Vector, @splat(11)));
        if (@reduce(.Or, special)) return false;
    }
    for (text[index..]) |byte| if (byte >= 0x80 or byte == 8 or byte == 9 or byte == 11) return false;
    return true;
}

/// Iterates the code points of text already known to be valid UTF-8, with
/// ASCII bytes taken directly.
const Points = struct {
    text: []const u8,
    index: usize = 0,

    fn init(text: []const u8) !Points {
        if (!isAscii(text) and !std.unicode.utf8ValidateSlice(text)) return error.InvalidUtf8;
        return .{ .text = text };
    }

    inline fn next(self: *Points) ?u21 {
        if (self.index >= self.text.len) return null;
        const first = self.text[self.index];
        if (first < 0x80) {
            self.index += 1;
            return first;
        }
        const length = std.unicode.utf8ByteSequenceLength(first) catch unreachable;
        defer self.index += length;
        return std.unicode.utf8Decode(self.text[self.index..][0..length]) catch unreachable;
    }
};

pub fn writeEncoded(writer: *std.Io.Writer, font: u32, text: []const u8) !void {
    _ = try fontData(font);
    if (isAscii(text)) ascii: {
        const out = (try writer.writableSliceGreedy(text.len * 2 + 2))[0 .. text.len * 2 + 2];
        out[0] = '<';
        const encoding = if (font < 12) 0 else font - 11;
        const hex = &ascii_hex[encoding];
        var start: usize = 0;
        if (printable_identity[encoding]) {
            // Sixteen printable bytes at a time are their own codes.
            while (start + 16 <= text.len) : (start += 16) {
                const chunk: Bytes16 = text[start..][0..16].*;
                if (!@reduce(.And, chunk -% @as(Bytes16, @splat(0x20)) < @as(Bytes16, @splat(0x5f)))) break;
                const high = hexDigits(chunk >> @splat(4));
                const low = hexDigits(chunk & @as(Bytes16, @splat(15)));
                out[1 + start * 2 ..][0..32].* = @shuffle(u8, high, low, interleave_digits);
            }
        }
        // Audited: `out` holds two digits per byte plus the brackets, and
        // the mask keeps table indexes below 128.
        @setRuntimeSafety(false);
        for (text[start..], start..) |byte, index| {
            const digits = hex[byte & 0x7f];
            if (digits[0] == 0) break :ascii;
            out[1 + index * 2 ..][0..2].* = digits;
        }
        out[out.len - 1] = '>';
        writer.advance(out.len);
        return;
    }
    var points = try Points.init(text);
    try writer.writeByte('<');
    var buffer: [256]u8 = undefined;
    var used: usize = 0;
    while (points.next()) |point| {
        const code = try encodePoint(font, point);
        buffer[used] = "0123456789ABCDEF"[code >> 4];
        buffer[used + 1] = "0123456789ABCDEF"[code & 15];
        used += 2;
        if (used == buffer.len) {
            try writer.writeAll(&buffer);
            used = 0;
        }
    }
    try writer.writeAll(buffer[0..used]);
    try writer.writeByte('>');
}

pub fn encodeHex(allocator: Allocator, font: u32, text: []const u8) ![]u8 {
    var output: std.Io.Writer.Allocating = .init(allocator);
    defer output.deinit();
    try writeEncoded(&output.writer, font, text);
    const bytes = output.written();
    return allocator.dupe(u8, bytes[1 .. bytes.len - 1]);
}

/// The advance of every ASCII character after every other: its width plus
/// the pair's kerning (zero for characters the font cannot measure), for
/// measuring long text with one lookup per character.
const PairTable = [128][128]i16;
var pair_tables: [names.len]std.atomic.Value(?*const PairTable) = @splat(.init(null));

/// `font`'s pair table, built on first use; null if it cannot be allocated.
fn pairTable(font: u32) ?*const PairTable {
    if (pair_tables[font].load(.acquire)) |table| return table;
    const table = std.heap.page_allocator.create(PairTable) catch return null;
    const data = metrics[font];
    const kerned = &ascii_kerned[font];
    const codes = &ascii_codes[if (font < 12) 0 else font - 11];
    const widths = &ascii_widths[font];
    for (table, 0..) |*row, left| {
        for (row, 0..) |*advance, right| {
            const adjustment: i32 = if ((kerned[left] >> @intCast(right)) & 1 != 0) kerning(font, data, @intCast(codes[left]), @intCast(codes[right])) else 0;
            const own: i32 = if (widths[right] == 0xFFFF) 0 else widths[right];
            advance.* = std.math.cast(i16, own + adjustment) orelse {
                std.heap.page_allocator.destroy(table);
                return null;
            };
        }
    }
    // Threads racing here build identical tables; the first one is kept.
    if (pair_tables[font].cmpxchgStrong(null, table, .acq_rel, .acquire)) |existing| {
        std.heap.page_allocator.destroy(table);
        return existing;
    }
    return table;
}

fn kerning(font: u32, data: []const u8, left: u8, right: u8) i16 {
    const key = (@as(u16, left) << 8) | right;
    var start: usize = kerning_starts[font][left];
    var end: usize = kerning_starts[font][@as(usize, left) + 1];
    while (start < end) {
        const middle = start + (end - start) / 2;
        const offset = 520 + middle * 4;
        const candidate = unaligned.load(u16, data[offset..][0..2]);
        if (candidate == key) return unaligned.load(i16, data[offset + 2 ..][0..2]);
        if (candidate < key) start = middle + 1 else end = middle;
    }
    return 0;
}

pub fn width(font: u32, text: []const u8, size: f64) !f64 {
    if (!std.math.isFinite(size)) return error.NonFiniteNumber;
    const data = try fontData(font);
    if (isAscii(text)) if (asciiUnits(font, data, text)) |units| {
        const result = @as(f64, @floatFromInt(units)) * (size / 1000);
        if (!std.math.isFinite(result)) return error.NonFiniteNumber;
        return result;
    };
    var points = try Points.init(text);
    var total: f64 = 0;
    var previous: ?u8 = null;
    while (points.next()) |point| {
        const code = try encodePoint(font, point);
        total += @floatFromInt(unaligned.load(u16, data[6 + @as(usize, code) * 2 ..][0..2]));
        if (previous) |left| total += @floatFromInt(kerning(font, data, left, code));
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
    // Common case: ASCII without tabs, backspaces or vertical tabs.
    if (isPlainAscii(text)) return allocator.dupe(u8, text);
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

/// The wrapping loop of `layout` for ASCII text whose break rules are single
/// ASCII bytes: same lines, measured from the ASCII tables. False (nothing
/// appended) when the text or rules need the general path.
fn layoutAscii(allocator: Allocator, font: u32, text: []const u8, size: f64, limit: f64, breaks: []const []const u8, lines: *std.ArrayList([]const u8)) !bool {
    if (!isAscii(text)) return false;
    const widths = &ascii_widths[font];
    // What ends a word's scan, one lookup per character: a line break
    // (before it), a character the font cannot measure, or a break rule
    // (after it).
    const line_break = 1;
    const unmeasured = 2;
    const break_after = 4;
    var stops: [128]u8 = @splat(0);
    for (widths, &stops) |advance, *stop| {
        if (advance == 0xFFFF) stop.* = unmeasured;
    }
    stops[10] = line_break;
    stops[13] = line_break;
    for (breaks) |rule| {
        if (rule.len != 1 or rule[0] >= 0x80) return false;
        stops[rule[0]] |= break_after;
    }
    const pairs = pairTable(font) orelse return false;
    const scale = size / 1000;
    var position: usize = 0;
    var line_start: usize = 0;
    var line_end: usize = 0;
    var line_width: f64 = 0;
    while (position < text.len) {
        const byte = text[position];
        if (byte == 10 or byte == 13 or byte == 12) {
            if (line_end > line_start) try lines.append(allocator, text[line_start..line_end]);
            position += 1;
            line_start = position;
            line_end = position;
            line_width = 0;
            continue;
        }
        const word_start = position;
        // The word (through its break character) is scanned and measured in
        // one pass: as `asciiUnits` of it, with no kerning before its first
        // character.
        var cursor = position;
        var units: i64 = 0;
        // No kerning before the first character: code point 0 (never
        // encodable, so never a previous character) has no pairs.
        var previous: u8 = 0;
        while (cursor < text.len) {
            // Audited: `cursor` is below `text.len`, and table indexes are
            // ASCII code points (checked above; the mask makes it plain).
            @setRuntimeSafety(false);
            const current = text[cursor] & 0x7f;
            const stop = stops[current];
            if (stop != 0) {
                if (stop & line_break != 0) break;
                if (stop & unmeasured != 0) {
                    lines.clearRetainingCapacity();
                    return false;
                }
                units += pairs[previous][current];
                cursor += 1;
                break;
            }
            units += pairs[previous][current];
            previous = current;
            cursor += 1;
        }
        const measured = @as(f64, @floatFromInt(units)) * scale;
        if (!std.math.isFinite(measured)) return error.NonFiniteNumber;
        if (line_width + measured > limit) {
            if (line_end > line_start) try lines.append(allocator, text[line_start..line_end]);
            line_start = word_start;
            line_width = 0;
        }
        line_end = cursor;
        line_width += measured;
        position = cursor;
    }
    if (line_end > line_start) try lines.append(allocator, text[line_start..line_end]);
    return true;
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
        if (try layoutAscii(allocator, font, cleaned, size, limit, breaks, &lines)) return .{ .text = cleaned, .lines = try lines.toOwnedSlice(allocator) };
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

test "pair tables hold the advances asciiUnits measures" {
    for (0..names.len) |font_index| {
        const font: u32 = @intCast(font_index);
        const pairs = pairTable(font) orelse return error.OutOfMemory;
        var kerned: usize = 0;
        for (32..127) |left| for (32..127) |right| {
            const pair = [2]u8{ @intCast(left), @intCast(right) };
            const both = asciiUnits(font, metrics[font], &pair) orelse continue;
            const first = asciiUnits(font, metrics[font], pair[0..1]).?;
            const second = asciiUnits(font, metrics[font], pair[1..2]).?;
            try std.testing.expectEqual(both - first, pairs[left][right]);
            if (pairs[left][right] != second) kerned += 1;
        };
        if (font == 4) try std.testing.expect(kerned > 100);
    }
}
