const std = @import("std");
const parser = @import("parser.zig");
const filters = @import("filters.zig");
const Allocator = std.mem.Allocator;
const Object = parser.Object;

pub const Info = struct {
    name: []const u8,
    units_per_em: f64,
    ascent: f64,
    descent: f64,
    cap_height: f64,
    x_height: f64,
    italic_angle: f64,
    bbox: [4]f64,
    flags: u32,
    cff: bool = false,
};
pub const Glyph = struct { id: u32, width: f64, code_points: []const u32 };
pub const Font = struct {
    reference: ?parser.Ref = null,
    /// Advances with each update (more glyphs used): see Document.frozen.
    revision: u32 = 0,
    arena: @import("arena.zig").Arena,
    info: Info,
    data: []const u8,
    glyphs: []const Glyph,

    pub fn create(allocator: Allocator, bytes: []const u8, info: Info, glyphs: []const Glyph) !*Font {
        if (bytes.len == 0 or bytes.len > 64 * 1024 * 1024 or glyphs.len > 65536 or info.name.len == 0 or info.name.len > 1024 or info.units_per_em <= 0) return error.InvalidCustomFont;
        for ([_]f64{ info.units_per_em, info.ascent, info.descent, info.cap_height, info.x_height, info.italic_angle } ++ info.bbox) |value| if (!std.math.isFinite(value)) {
            return error.InvalidCustomFont;
        };
        var previous: ?u32 = null;
        var point_count: usize = 0;
        const scale = 1000 / info.units_per_em;
        if (!std.math.isFinite(scale)) return error.InvalidCustomFont;
        for ([_]f64{ info.ascent, info.descent, info.cap_height, info.x_height } ++ info.bbox) |value| if (!std.math.isFinite(value * scale)) {
            return error.InvalidCustomFont;
        };
        for (glyphs) |glyph| {
            if (glyph.id > 65535 or !std.math.isFinite(glyph.width * scale)) return error.InvalidCustomGlyph;
            if (glyph.code_points.len > 1048576 - point_count) return error.InvalidCustomGlyph;
            point_count += glyph.code_points.len;
            if (previous) |last| if (glyph.id <= last) {
                return error.InvalidCustomGlyph;
            };
            for (glyph.code_points) |point| if (point > 0x10ffff or point >= 0xd800 and point <= 0xdfff) {
                return error.InvalidUnicodeCodePoint;
            };
            previous = glyph.id;
        }
        const font = try allocator.create(Font);
        font.* = .{ .arena = .init(allocator), .info = info, .data = "", .glyphs = &.{} };
        errdefer font.deinit(allocator);
        const owned = font.arena.allocator();
        font.info.name = try owned.dupe(u8, info.name);
        font.data = try owned.dupe(u8, bytes);
        const copied = try owned.dupe(Glyph, glyphs);
        for (copied) |*glyph| glyph.code_points = try owned.dupe(u32, glyph.code_points);
        font.glyphs = copied;
        return font;
    }

    pub fn deinit(self: *Font, allocator: Allocator) void {
        self.arena.deinit();
        allocator.destroy(self);
    }

    pub fn width(self: *const Font, advances: []const f64, size: f64) !f64 {
        if (!std.math.isFinite(size)) return error.NonFiniteNumber;
        var total: f64 = 0;
        for (advances) |advance| {
            if (!std.math.isFinite(advance)) return error.NonFiniteNumber;
            total += advance * (1000 / self.info.units_per_em);
        }
        const result = total * (size / 1000);
        if (!std.math.isFinite(result)) return error.NonFiniteNumber;
        return result;
    }

    fn vertical(self: *const Font) f64 {
        const top = if (self.info.ascent == 0) self.info.bbox[3] else self.info.ascent;
        const bottom = if (self.info.descent == 0) self.info.bbox[1] else self.info.descent;
        const scale = 1000 / self.info.units_per_em;
        return top * scale - bottom * scale;
    }

    pub fn height(self: *const Font, size: f64, descender: bool) !f64 {
        if (!std.math.isFinite(size)) return error.NonFiniteNumber;
        return (self.vertical() - if (descender) @as(f64, 0) else @abs(self.info.descent)) / 1000 * size;
    }

    pub fn sizeAtHeight(self: *const Font, value: f64) !f64 {
        if (!std.math.isFinite(value) or self.vertical() == 0) return error.InvalidFontHeight;
        return 1000 * value / self.vertical();
    }

    pub fn embed(self: *const Font, snapshot: *parser.Snapshot, workspace: Allocator) !Object {
        const allocator = snapshot.allocator;
        const scale = 1000 / self.info.units_per_em;
        var program = try dictionary(allocator, &.{.{ .key = "Filter", .value = .{ .name = "FlateDecode" } }});
        if (self.info.cff) program = try parser.put(allocator, program, "Subtype", .{ .name = "CIDFontType0C" });
        const program_ref = try snapshot.add(.{ .stream = .{ .dictionary = program.dictionary, .data = try filters.compress(allocator, workspace, self.data) } });
        const bounds = try allocator.alloc(Object, 4);
        for (bounds, self.info.bbox) |*value, number| value.* = .{ .real = number * scale };
        var descriptor = try dictionary(allocator, &.{
            .{ .key = "Type", .value = .{ .name = "FontDescriptor" } },
            .{ .key = "FontName", .value = .{ .name = self.info.name } },
            .{ .key = "Flags", .value = .{ .integer = self.info.flags } },
            .{ .key = "FontBBox", .value = .{ .array = bounds } },
            .{ .key = "ItalicAngle", .value = .{ .real = self.info.italic_angle } },
            .{ .key = "Ascent", .value = .{ .real = self.info.ascent * scale } },
            .{ .key = "Descent", .value = .{ .real = self.info.descent * scale } },
            .{ .key = "CapHeight", .value = .{ .real = self.info.cap_height * scale } },
            .{ .key = "XHeight", .value = .{ .real = self.info.x_height * scale } },
            .{ .key = "StemV", .value = .{ .integer = 0 } },
        });
        descriptor = try parser.put(allocator, descriptor, if (self.info.cff) "FontFile3" else "FontFile2", program_ref);
        var widths: std.ArrayList(Object) = .empty;
        var start: usize = 0;
        while (start < self.glyphs.len) {
            var end = start + 1;
            while (end < self.glyphs.len and self.glyphs[end].id == self.glyphs[end - 1].id + 1) end += 1;
            try widths.append(allocator, .{ .integer = self.glyphs[start].id });
            const values = try allocator.alloc(Object, end - start);
            for (self.glyphs[start..end], values) |glyph, *value| value.* = .{ .real = glyph.width * scale };
            try widths.append(allocator, .{ .array = values });
            start = end;
        }
        const system = try dictionary(allocator, &.{
            .{ .key = "Registry", .value = .{ .string = "Adobe" } },
            .{ .key = "Ordering", .value = .{ .string = "Identity" } },
            .{ .key = "Supplement", .value = .{ .integer = 0 } },
        });
        const descendant = try dictionary(allocator, &.{
            .{ .key = "Type", .value = .{ .name = "Font" } },
            .{ .key = "Subtype", .value = .{ .name = if (self.info.cff) "CIDFontType0" else "CIDFontType2" } },
            .{ .key = "BaseFont", .value = .{ .name = self.info.name } },
            .{ .key = "CIDToGIDMap", .value = .{ .name = "Identity" } },
            .{ .key = "CIDSystemInfo", .value = system },
            .{ .key = "FontDescriptor", .value = try snapshot.add(descriptor) },
            .{ .key = "W", .value = .{ .array = widths.items } },
        });
        const unicode_dictionary = try dictionary(allocator, &.{.{ .key = "Filter", .value = .{ .name = "FlateDecode" } }});
        const unicode = try snapshot.add(.{ .stream = .{ .dictionary = unicode_dictionary.dictionary, .data = try filters.compress(allocator, workspace, try self.cmap(allocator)) } });
        const root = try dictionary(allocator, &.{
            .{ .key = "Type", .value = .{ .name = "Font" } },
            .{ .key = "Subtype", .value = .{ .name = "Type0" } },
            .{ .key = "BaseFont", .value = .{ .name = self.info.name } },
            .{ .key = "Encoding", .value = .{ .name = "Identity-H" } },
            .{ .key = "DescendantFonts", .value = .{ .array = try allocator.dupe(Object, &.{try snapshot.add(descendant)}) } },
            .{ .key = "ToUnicode", .value = unicode },
        });
        if (self.reference) |reference| {
            try snapshot.replace(reference, root);
            return .{ .reference = reference };
        }
        return snapshot.add(root);
    }

    fn cmap(self: *const Font, allocator: Allocator) ![]const u8 {
        var output: std.Io.Writer.Allocating = .init(allocator);
        try output.writer.writeAll("/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <ffff>\nendcodespacerange\n");
        var offset: usize = 0;
        while (offset < self.glyphs.len) {
            const end = @min(offset + 100, self.glyphs.len);
            try output.writer.print("{d} beginbfchar\n", .{end - offset});
            for (self.glyphs[offset..end]) |glyph| {
                try output.writer.print("<{X:0>4}> <", .{glyph.id});
                for (glyph.code_points) |point| {
                    if (point <= 0xffff) try output.writer.print("{X:0>4}", .{point}) else {
                        const scalar = point - 0x10000;
                        try output.writer.print("{X:0>4}{X:0>4}", .{ 0xd800 + (scalar >> 10), 0xdc00 + (scalar & 1023) });
                    }
                }
                try output.writer.writeAll(">\n");
            }
            try output.writer.writeAll("endbfchar\n");
            offset = end;
        }
        try output.writer.writeAll("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
        return output.written();
    }
};

fn dictionary(allocator: Allocator, entries: []const parser.objects.Entry) !Object {
    return .{ .dictionary = try allocator.dupe(parser.objects.Entry, entries) };
}

pub fn encode(allocator: Allocator, glyphs: []const u32) ![]const u8 {
    var output: std.Io.Writer.Allocating = .init(allocator);
    defer output.deinit();
    for (glyphs) |id| {
        if (id > 65535) return error.InvalidCustomGlyph;
        try output.writer.print("{X:0>4}", .{id});
    }
    return allocator.dupe(u8, output.written());
}

test "Unicode maps split bfchar sections at one hundred glyphs" {
    var glyphs: [205]Glyph = undefined;
    var points: [205][1]u32 = undefined;
    for (&glyphs, &points, 0..) |*glyph, *point, index| {
        point.* = .{@intCast(0x1000 + index)};
        glyph.* = .{ .id = @intCast(index + 1), .width = 500, .code_points = point };
    }
    const info = Info{ .name = "MapTest", .units_per_em = 1000, .ascent = 800, .descent = -200, .cap_height = 700, .x_height = 500, .italic_angle = 0, .bbox = .{ 0, -200, 500, 800 }, .flags = 4 };
    const font = try Font.create(std.testing.allocator, "font", info, &glyphs);
    defer font.deinit(std.testing.allocator);
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    const mapping = try font.cmap(arena.allocator());
    try std.testing.expectEqual(@as(usize, 2), std.mem.count(u8, mapping, "100 beginbfchar\n"));
    try std.testing.expectEqual(@as(usize, 1), std.mem.count(u8, mapping, "5 beginbfchar\n"));
    try std.testing.expect(std.mem.indexOf(u8, mapping, "<00CD> <10CC>") != null);
}
