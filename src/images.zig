const std = @import("std");
const Allocator = std.mem.Allocator;
const filters = @import("filters.zig");
const objects = @import("objects.zig");

pub const Image = struct {
    arena: @import("arena.zig").Arena,
    reference: ?objects.Ref = null,
    width: u32 = 0,
    height: u32 = 0,
    bits: u8 = 8,
    space: enum { gray, rgb, cmyk } = .rgb,
    jpeg: bool = false,
    data: []const u8 = "",
    alpha: ?[]const u8 = null,

    pub fn deinit(self: *Image, allocator: Allocator) void {
        self.arena.deinit();
        allocator.destroy(self);
    }
};

fn create(allocator: Allocator) !*Image {
    const image = try allocator.create(Image);
    image.* = .{ .arena = .init(allocator) };
    return image;
}

pub fn jpeg(allocator: Allocator, input: []const u8) !*Image {
    if (input.len < 2 or !std.mem.eql(u8, input[0..2], "\xff\xd8")) return error.InvalidJpeg;
    var position: usize = 2;
    while (position < input.len) {
        if (input[position] != 0xff) return error.InvalidJpegMarker;
        while (position < input.len and input[position] == 0xff) position += 1;
        if (position == input.len) return error.InvalidJpeg;
        const marker = input[position];
        position += 1;
        if (marker == 0xd9 or marker == 0xda) return error.MissingJpegFrame;
        if (marker == 0x01 or marker >= 0xd0 and marker <= 0xd8) continue;
        if (input.len - position < 2) return error.InvalidJpegLength;
        const length = std.mem.readInt(u16, input[position..][0..2], .big);
        if (length < 2 or length > input.len - position) return error.InvalidJpegLength;
        const frame = marker >= 0xc0 and marker <= 0xcf and marker != 0xc4 and marker != 0xc8 and marker != 0xcc;
        if (frame) {
            if (length < 8) return error.InvalidJpegFrame;
            const bits = input[position + 2];
            const height = std.mem.readInt(u16, input[position + 3 ..][0..2], .big);
            const width = std.mem.readInt(u16, input[position + 5 ..][0..2], .big);
            const channels = input[position + 7];
            if (bits == 0 or bits > 16 or width == 0 or height == 0 or length < 8 + @as(usize, channels) * 3) return error.InvalidJpegFrame;
            if (channels != 1 and channels != 3 and channels != 4) return error.UnsupportedJpegChannels;
            const image = try create(allocator);
            errdefer image.deinit(allocator);
            image.width = width;
            image.height = height;
            image.bits = bits;
            image.space = if (channels == 1) .gray else if (channels == 4) .cmyk else .rgb;
            image.jpeg = true;
            image.data = try image.arena.allocator().dupe(u8, input);
            return image;
        }
        position += length;
    }
    return error.MissingJpegFrame;
}

fn sample(row: []const u8, index: usize, depth: u8) u16 {
    if (depth == 16) return std.mem.readInt(u16, row[index * 2 ..][0..2], .big);
    if (depth == 8) return row[index];
    const bit = index * depth;
    const shift: u3 = @intCast(8 - depth - bit % 8);
    return (row[bit / 8] >> shift) & ((@as(u16, 1) << @as(u4, @intCast(depth))) - 1);
}

fn byteSample(value: u16, depth: u8) u8 {
    if (depth == 16) return @intCast(value >> 8);
    const maximum: u32 = (@as(u32, 1) << @as(u5, @intCast(depth))) - 1;
    return @intCast(@as(u32, value) * 255 / maximum);
}

/// Recently embedded PNGs by content. Decoding a PNG and recompressing its
/// pixel planes dominates embedding, and the same image is often embedded
/// again (a logo in every generated document). Entries are private copies
/// of the input and of the result; a hit compares the whole input.
const png_cache_entries = 4;
const png_cache_limit = 16 * 1024 * 1024;
const CachedPng = struct {
    input: []u8,
    width: u32,
    height: u32,
    bits: u8,
    data: []u8,
    alpha: ?[]u8,

    fn free(self: CachedPng) void {
        cache_allocator.free(self.input);
        cache_allocator.free(self.data);
        if (self.alpha) |alpha| cache_allocator.free(alpha);
    }
};
const cache_allocator = if (@import("builtin").link_libc) std.heap.c_allocator else std.heap.page_allocator;
var png_cache: [png_cache_entries]?CachedPng = @splat(null);
var png_cache_next: usize = 0;
var png_cache_locked: std.atomic.Value(bool) = .init(false);

fn lockPngCache() void {
    while (png_cache_locked.cmpxchgWeak(false, true, .acquire, .monotonic) != null) std.atomic.spinLoopHint();
}

fn unlockPngCache() void {
    png_cache_locked.store(false, .release);
}

fn cachedPng(allocator: Allocator, input: []const u8) !?*Image {
    lockPngCache();
    defer unlockPngCache();
    for (png_cache) |optional| {
        const entry = optional orelse continue;
        if (!std.mem.eql(u8, entry.input, input)) continue;
        const image = try create(allocator);
        errdefer image.deinit(allocator);
        const arena = image.arena.allocator();
        image.width = entry.width;
        image.height = entry.height;
        image.bits = entry.bits;
        image.data = try arena.dupe(u8, entry.data);
        if (entry.alpha) |alpha| image.alpha = try arena.dupe(u8, alpha);
        return image;
    }
    return null;
}

fn rememberPng(input: []const u8, image: *const Image) void {
    if (image.space != .rgb or image.jpeg) return;
    const total = input.len + image.data.len + if (image.alpha) |alpha| alpha.len else 0;
    if (total > png_cache_limit) return;
    const input_copy = cache_allocator.dupe(u8, input) catch return;
    const data_copy = cache_allocator.dupe(u8, image.data) catch {
        cache_allocator.free(input_copy);
        return;
    };
    const alpha_copy: ?[]u8 = if (image.alpha) |alpha| cache_allocator.dupe(u8, alpha) catch {
        cache_allocator.free(input_copy);
        cache_allocator.free(data_copy);
        return;
    } else null;
    lockPngCache();
    defer unlockPngCache();
    if (png_cache[png_cache_next]) |old| old.free();
    png_cache[png_cache_next] = .{ .input = input_copy, .width = image.width, .height = image.height, .bits = image.bits, .data = data_copy, .alpha = alpha_copy };
    png_cache_next = (png_cache_next + 1) % png_cache_entries;
}

/// Off in unit tests, whose allocation-failure checks need every call to
/// decode (the cache has its own test).
const png_cache_enabled = !@import("builtin").is_test;

pub fn png(allocator: Allocator, input: []const u8) !*Image {
    if (png_cache_enabled) if (try cachedPng(allocator, input)) |image| return image;
    const image = try decodePng(allocator, input);
    if (png_cache_enabled) rememberPng(input, image);
    return image;
}

test "the PNG cache returns copies of a remembered result for identical input only" {
    const allocator = std.testing.allocator;
    const input = "\x89PNG\r\n\x1a\nnot really a png";
    const original = try create(allocator);
    defer original.deinit(allocator);
    original.width = 3;
    original.height = 2;
    original.data = "pixels";
    original.alpha = "mask";
    rememberPng(input, original);
    const hit = (try cachedPng(allocator, input)).?;
    defer hit.deinit(allocator);
    try std.testing.expectEqual(@as(u32, 3), hit.width);
    try std.testing.expectEqualStrings("pixels", hit.data);
    try std.testing.expectEqualStrings("mask", hit.alpha.?);
    try std.testing.expect(hit.data.ptr != original.data.ptr);
    try std.testing.expect((try cachedPng(allocator, input[0 .. input.len - 1])) == null);
    lockPngCache();
    defer unlockPngCache();
    for (&png_cache) |*entry| if (entry.*) |cached| {
        cached.free();
        entry.* = null;
    };
}

/// A decoded PNG as 8-bit RGB and alpha planes (alpha is 255 where the image
/// has no transparency); `color` is the PNG color type.
pub const PngPixels = struct { width: u32, height: u32, color: u8, rgb: []u8, alpha: []u8 };

fn decodePng(allocator: Allocator, input: []const u8) !*Image {
    var arena = @import("arena.zig").Arena.init(allocator);
    defer arena.deinit();
    const temporary = arena.allocator();
    const pixels = try pngPixels(temporary, input);
    const image = try create(allocator);
    errdefer image.deinit(allocator);
    image.width = pixels.width;
    image.height = pixels.height;
    // Decoded pixels are recompressed at the fastest level: deflate of the
    // full-size planes dominates embedding time, and level 6 costs about
    // twice as long for image data roughly 8% smaller.
    image.data = try filters.compressFast(image.arena.allocator(), temporary, pixels.rgb);
    for (pixels.alpha) |value| {
        if (value != 255) {
            image.alpha = try filters.compressFast(image.arena.allocator(), temporary, pixels.alpha);
            break;
        }
    }
    return image;
}

/// Decodes `input` with every allocation (planes included) in `temporary`.
pub fn pngPixels(temporary: Allocator, input: []const u8) !PngPixels {
    if (!std.mem.startsWith(u8, input, "\x89PNG\r\n\x1a\n")) return error.InvalidPng;
    var position: usize = 8;
    var width: u32 = 0;
    var height: u32 = 0;
    var depth: u8 = 0;
    var color: u8 = 0;
    var interlaced = false;
    var header = false;
    var ended = false;
    var palette: []const u8 = "";
    var transparency: ?[]const u8 = null;
    var compressed: std.ArrayList(u8) = .empty;
    while (position < input.len) {
        if (input.len - position < 12) return error.InvalidPngChunk;
        const length: usize = std.mem.readInt(u32, input[position..][0..4], .big);
        if (length > input.len - position - 12) return error.InvalidPngChunk;
        const kind = input[position + 4 ..][0..4];
        const payload = input[position + 8 ..][0..length];
        const checksum = std.mem.readInt(u32, input[position + 8 + length ..][0..4], .big);
        if (std.hash.Crc32.hash(input[position + 4 ..][0 .. length + 4]) != checksum) return error.InvalidPngChecksum;
        position += length + 12;
        if (std.mem.eql(u8, kind, "IHDR")) {
            if (header or length != 13 or position != 33) return error.InvalidPngHeader;
            width = std.mem.readInt(u32, payload[0..4], .big);
            height = std.mem.readInt(u32, payload[4..8], .big);
            depth = payload[8];
            color = payload[9];
            if (width == 0 or height == 0 or @as(u64, width) * height > filters.max_decoded_size / 4) return error.ImageTooLarge;
            const valid_depth = switch (color) {
                0 => depth == 1 or depth == 2 or depth == 4 or depth == 8 or depth == 16,
                3 => depth == 1 or depth == 2 or depth == 4 or depth == 8,
                2, 4, 6 => depth == 8 or depth == 16,
                else => false,
            };
            if (!valid_depth or payload[10] != 0 or payload[11] != 0 or payload[12] > 1) return error.UnsupportedPngHeader;
            interlaced = payload[12] == 1;
            header = true;
        } else {
            if (!header) return error.MissingPngHeader;
            if (std.mem.eql(u8, kind, "PLTE")) {
                if (length == 0 or length > 768 or length % 3 != 0 or palette.len != 0 or compressed.items.len != 0) return error.InvalidPngPalette;
                palette = payload;
            } else if (std.mem.eql(u8, kind, "tRNS")) {
                if (transparency != null or compressed.items.len != 0) return error.InvalidPngTransparency;
                transparency = payload;
            } else if (std.mem.eql(u8, kind, "IDAT")) {
                if (payload.len > filters.max_decoded_size - compressed.items.len) return error.ImageTooLarge;
                try compressed.appendSlice(temporary, payload);
            } else if (std.mem.eql(u8, kind, "IEND")) {
                if (length != 0) return error.InvalidPngChunk;
                ended = true;
                break;
            } else if (std.mem.eql(u8, kind, "acTL")) {
                if (length != 8 or std.mem.readInt(u32, payload[0..4], .big) != 1) return error.AnimatedPngUnsupported;
            } else if (std.mem.eql(u8, kind, "fdAT")) return error.AnimatedPngUnsupported else if (kind[0] & 0x20 == 0) return error.UnsupportedPngChunk;
        }
    }
    if (!ended or compressed.items.len == 0 or (color == 3 and palette.len == 0)) return error.IncompletePng;
    if (transparency) |alpha| {
        if (switch (color) {
            0 => alpha.len != 2,
            2 => alpha.len != 6,
            3 => alpha.len > palette.len / 3,
            else => true,
        }) return error.InvalidPngTransparency;
    }
    const dictionary = [_]objects.Entry{.{ .key = "Filter", .value = .{ .name = "FlateDecode" } }};
    const decoded = try filters.decode(temporary, .{ .stream = .{ .dictionary = @constCast(&dictionary), .data = compressed.items } });
    const pixels = @as(usize, width) * height;
    const rgb = try temporary.alloc(u8, pixels * 3);
    const alpha = try temporary.alloc(u8, pixels);
    @memset(alpha, 255);
    const channels: usize = switch (color) {
        0, 3 => 1,
        2 => 3,
        4 => 2,
        6 => 4,
        else => unreachable,
    };
    const adam7 = [_][4]usize{ .{ 0, 0, 8, 8 }, .{ 4, 0, 8, 8 }, .{ 0, 4, 4, 8 }, .{ 2, 0, 4, 4 }, .{ 0, 2, 2, 4 }, .{ 1, 0, 2, 2 }, .{ 0, 1, 1, 2 } };
    const plain = [_][4]usize{.{ 0, 0, 1, 1 }};
    const passes: []const [4]usize = if (interlaced) &adam7 else &plain;
    position = 0;
    for (passes) |pass| {
        const pass_width = if (width <= pass[0]) 0 else (width - pass[0] + pass[2] - 1) / pass[2];
        const pass_height = if (height <= pass[1]) 0 else (height - pass[1] + pass[3] - 1) / pass[3];
        if (pass_width == 0 or pass_height == 0) continue;
        const row_size = (pass_width * channels * depth + 7) / 8;
        const bytes = (row_size + 1) * pass_height;
        if (bytes > decoded.len - position) return error.InvalidPngData;
        const parameters = [_]objects.Entry{
            .{ .key = "Predictor", .value = .{ .integer = 15 } },
            .{ .key = "Columns", .value = .{ .integer = @intCast(pass_width) } },
            .{ .key = "Colors", .value = .{ .integer = @intCast(channels) } },
            .{ .key = "BitsPerComponent", .value = .{ .integer = depth } },
        };
        const rows = try filters.unpredict(temporary, decoded[position..][0..bytes], .{ .dictionary = @constCast(&parameters) });
        position += bytes;
        if (depth == 8 and !interlaced and (color == 2 or color == 6) and (color == 6 or transparency == null)) {
            // Common case: 8-bit RGB/RGBA rows map straight onto the planes.
            if (color == 2) {
                @memcpy(rgb, rows[0 .. pixels * 3]);
            } else for (0..pixels) |pixel| {
                rgb[pixel * 3 ..][0..3].* = rows[pixel * 4 ..][0..3].*;
                alpha[pixel] = rows[pixel * 4 + 3];
            }
            continue;
        }
        for (0..pass_height) |row_index| {
            const row = rows[row_index * row_size ..][0..row_size];
            for (0..pass_width) |column| {
                const destination = (pass[1] + row_index * pass[3]) * width + pass[0] + column * pass[2];
                var samples: [4]u16 = @splat(0);
                for (0..channels) |channel| samples[channel] = sample(row, column * channels + channel, depth);
                const target = rgb[destination * 3 ..][0..3];
                switch (color) {
                    0, 4 => {
                        @memset(target, byteSample(samples[0], depth));
                        if (color == 4) {
                            alpha[destination] = byteSample(samples[1], depth);
                        } else if (transparency) |key| {
                            if (samples[0] == std.mem.readInt(u16, key[0..2], .big)) alpha[destination] = 0;
                        }
                    },
                    2, 6 => {
                        for (target, 0..) |*value, channel| value.* = byteSample(samples[channel], depth);
                        if (color == 6) {
                            alpha[destination] = byteSample(samples[3], depth);
                        } else if (transparency) |key| {
                            var match = true;
                            for (0..3) |channel| if (samples[channel] != std.mem.readInt(u16, key[channel * 2 ..][0..2], .big)) {
                                match = false;
                            };
                            if (match) alpha[destination] = 0;
                        }
                    },
                    3 => {
                        const palette_offset = @as(usize, samples[0]) * 3;
                        if (palette_offset + 3 > palette.len) return error.InvalidPngPalette;
                        @memcpy(target, palette[palette_offset..][0..3]);
                        if (transparency) |table| if (samples[0] < table.len) {
                            alpha[destination] = table[samples[0]];
                        };
                    },
                    else => unreachable,
                }
            }
        }
    }
    if (position != decoded.len) return error.InvalidPngData;
    return .{ .width = width, .height = height, .color = color, .rgb = rgb, .alpha = alpha };
}
