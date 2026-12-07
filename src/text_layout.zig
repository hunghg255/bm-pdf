//! lib/text/layout.js for ASCII text in a standard font, step for step (same
//! arithmetic in the same order, so the same numbers): the layouts of a
//! text field's widgets computed without leaving native code. Anything
//! else (other text, fonts or errors) returns null and the caller uses the
//! JavaScript layout, which also raises its errors.
const std = @import("std");
const standard_fonts = @import("standard_fonts.zig");
const text_appearance = @import("text_appearance.zig");

pub const Mode = enum(u32) { single = 0, multiline = 1, combed = 2 };
pub const Bounds = struct { x: f64, y: f64, width: f64, height: f64 };

pub const Font = struct {
    /// The document's font id (written into the layout).
    id: u32,
    /// The standard font measured with.
    metrics: u32,
    name: []const u8,

    fn width(self: Font, text: []const u8, size: f64) ?f64 {
        return standard_fonts.width(self.metrics, text, size) catch null;
    }

    fn height(self: Font, size: f64, descender: bool) ?f64 {
        return standard_fonts.height(self.metrics, size, descender) catch null;
    }
};

/// Whether `text` can take this path: ASCII only (so one byte is one
/// UTF-16 unit, and JavaScript's whitespace and trimming are ASCII's).
pub fn supported(text: []const u8) bool {
    for (text) |byte| if (byte >= 0x80) return false;
    return true;
}

/// cleanText: tabs become four spaces; backspace and vertical tab go.
fn clean(allocator: std.mem.Allocator, text: []const u8) ![]u8 {
    var output: std.ArrayList(u8) = .empty;
    try output.ensureTotalCapacity(allocator, text.len);
    for (text) |byte| switch (byte) {
        9 => try output.appendSlice(allocator, "    "),
        8, 11 => {},
        else => try output.append(allocator, byte),
    };
    return output.items;
}

fn isNewline(byte: u8) bool {
    return byte == '\n' or byte == 12 or byte == '\r' or byte == 11;
}

/// JavaScript's /\s/ for ASCII.
fn isSpace(byte: u8) bool {
    return byte == ' ' or (byte >= 9 and byte <= 13);
}

fn mergeLines(text: []u8) []u8 {
    for (text) |*byte| if (isNewline(byte.*)) {
        byte.* = ' ';
    };
    return text;
}

fn sizeFor(lines: []const []const u8, font: Font, bounds: Bounds, multiline: bool) ?f64 {
    var size: f64 = 4;
    while (size < 500) : (size += 1) {
        var used: f64 = 0;
        for (lines) |line| {
            used += 1;
            var remaining = bounds.width;
            var words = std.mem.splitScalar(u8, line, ' ');
            while (words.next()) |word| {
                // The word with its following space (the next byte of the
                // line), except the last.
                const start = @intFromPtr(word.ptr) - @intFromPtr(line.ptr);
                const measured = if (words.index == null) word else line[start..][0 .. word.len + 1];
                const width = font.width(measured, size) orelse return null;
                remaining -= width;
                if (remaining <= 0) {
                    used += 1;
                    remaining = bounds.width - width;
                }
            }
        }
        if (!multiline and used > @as(f64, @floatFromInt(lines.len))) return size - 1;
        const height = font.height(size, true) orelse return null;
        if ((height + height * 0.2) * used > @abs(bounds.height)) return size - 1;
    }
    return 500;
}

fn horizontal(bounds: Bounds, alignment: u32, width: f64) f64 {
    return if (alignment == 1) bounds.x + bounds.width / 2 - width / 2 else if (alignment == 2) bounds.x + bounds.width - width else bounds.x;
}

fn encode(allocator: std.mem.Allocator, font: Font, text: []const u8) ?[]const u8 {
    return standard_fonts.encodeHex(allocator, font.metrics, text) catch null;
}

fn unset(size: ?f64) bool {
    return size == null or size.? == 0;
}

/// layoutText(text, font, bounds, mode, alignment, preferred, count) for
/// this font; null where the JavaScript layout must run instead.
pub fn layout(allocator: std.mem.Allocator, scratch: std.mem.Allocator, text: []const u8, font: Font, bounds: Bounds, mode: Mode, alignment: u32, preferred: ?f64, count: ?u32) !?text_appearance.Layout {
    if (!supported(text)) return null;
    const cleaned = try clean(scratch, text);
    switch (mode) {
        .single => {
            const line = mergeLines(cleaned);
            const size = if (unset(preferred)) sizeFor(&.{line}, font, bounds, false) orelse return null else preferred.?;
            const encoded = encode(allocator, font, line) orelse return null;
            const width = font.width(line, size) orelse return null;
            const height = font.height(size, false) orelse return null;
            const x = horizontal(bounds, alignment, width);
            const y = bounds.y + (bounds.height / 2 - height / 2);
            const lines = try allocator.alloc(text_appearance.Line, 1);
            lines[0] = .{ .encoded = encoded, .x = x, .y = y, .height = height };
            return .{ .font = font.id, .font_name = font.name, .font_size = size, .lines = lines };
        },
        .multiline => {
            var inputs: std.ArrayList([]const u8) = .empty;
            var parts = std.mem.splitAny(u8, cleaned, "\n\x0c\r\x0b");
            while (parts.next()) |part| try inputs.append(scratch, part);
            const size = if (unset(preferred)) sizeFor(inputs.items, font, bounds, true) orelse return null else preferred.?;
            const height = font.height(size, true) orelse return null;
            const line_height = height + height * 0.2;
            var lines: std.ArrayList(text_appearance.Line) = .empty;
            var y = bounds.y + bounds.height;
            for (inputs.items) |input| {
                var remainder: ?[]const u8 = input;
                while (remainder) |rest| {
                    const selected = splitOutLine(rest, bounds.width, font, size) orelse return null;
                    const x = horizontal(bounds, alignment, selected.width);
                    y -= line_height;
                    try lines.append(allocator, .{ .encoded = encode(allocator, font, selected.line) orelse return null, .x = x, .y = y, .height = height });
                    remainder = if (selected.remainder) |left| std.mem.trim(u8, left, " \t\n\x0b\x0c\r") else null;
                }
            }
            return .{ .font = font.id, .font_name = font.name, .font_size = size, .lines = lines.items, .line_height = line_height };
        },
        .combed => {
            const line = mergeLines(cleaned);
            const cells_count = count orelse return null;
            if (line.len > cells_count) return null;
            const cell_width = bounds.width / @as(f64, @floatFromInt(cells_count));
            const size = if (unset(preferred)) (combedSizeFor(line, font, bounds, cell_width) orelse return null) else preferred.?;
            const height = font.height(size, false) orelse return null;
            const y = bounds.y + (bounds.height / 2 - height / 2);
            const cells = try allocator.alloc(text_appearance.Line, cells_count);
            for (cells, 0..) |*cell, offset| {
                const character = if (offset < line.len) line[offset..][0..1] else "";
                const width = font.width(character, size) orelse return null;
                const center = bounds.x + (cell_width * @as(f64, @floatFromInt(offset)) + cell_width / 2);
                cell.* = .{ .encoded = encode(allocator, font, character) orelse return null, .x = center - width / 2, .y = y, .height = height };
            }
            return .{ .font = font.id, .font_name = font.name, .font_size = size, .lines = cells };
        },
    }
}

const Selected = struct { line: []const u8, width: f64, remainder: ?[]const u8 };

fn splitOutLine(input: []const u8, maximum: f64, font: Font, size: f64) ?Selected {
    var end = input.len;
    while (end > 0) {
        const line = input[0..end];
        const width = font.width(line, size) orelse return null;
        if (width < maximum) return .{ .line = line, .width = width, .remainder = if (end < input.len) input[end..] else null };
        var whitespace: usize = 0;
        var index = line.len;
        while (index > 0) : (index -= 1) {
            if (index < line.len and isSpace(line[index])) {
                whitespace = index;
                break;
            }
        }
        end = whitespace;
    }
    return .{ .line = input, .width = font.width(input, size) orelse return null, .remainder = null };
}

fn combedSizeFor(line: []const u8, font: Font, bounds: Bounds, cell_width: f64) ?f64 {
    var candidate: f64 = 4;
    while (candidate < 500) : (candidate += 1) {
        for (0..line.len) |index| {
            if ((font.width(line[index..][0..1], candidate) orelse return null) > cell_width * 0.75) return candidate - 1;
        }
        if ((font.height(candidate, false) orelse return null) > bounds.height) return candidate - 1;
    }
    return 500;
}

test "single-line layout centres the text and picks the largest size that fits" {
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    const allocator = arena.allocator();
    const font = Font{ .id = 7, .metrics = 4, .name = "Helvetica" };
    const bounds = Bounds{ .x = 2, .y = 2, .width = 100, .height = 16 };
    const result = (try layout(allocator, allocator, "Hi\tthere", font, bounds, .single, 1, null, null)).?;
    try std.testing.expect(result.font_size > 4 and result.font_size < 16);
    try std.testing.expectEqual(@as(usize, 1), result.lines.len);
    try std.testing.expectEqualStrings("4869202020207468657265", result.lines[0].encoded);
    try std.testing.expect((try layout(allocator, allocator, "caf\xc3\xa9", font, bounds, .single, 0, 12, null)) == null);
    try std.testing.expect((try layout(allocator, allocator, "toolong", font, bounds, .combed, 0, 12, 3)) == null);
    const combed = (try layout(allocator, allocator, "ab", font, bounds, .combed, 0, 12, 4)).?;
    try std.testing.expectEqual(@as(usize, 4), combed.lines.len);
    try std.testing.expectEqualStrings("", combed.lines[3].encoded);
    const multi = (try layout(allocator, allocator, "one two three four five six\nseven", font, .{ .x = 0, .y = 0, .width = 40, .height = 200 }, .multiline, 0, 10, null)).?;
    try std.testing.expect(multi.lines.len > 2);
    try std.testing.expect(multi.line_height != null);
}
