//! zlib compression for short inputs (appearance streams, small content
//! streams): greedy LZ77 over one fixed-Huffman block. std.compress.flate
//! sets up tens of kilobytes of state and builds dynamic Huffman trees per
//! stream, which costs far more than the few hundred bytes being compressed;
//! for such inputs the fixed code's output is within a few percent.
const std = @import("std");
const unaligned = @import("unaligned.zig");
const Allocator = std.mem.Allocator;

/// Inputs up to this size go through `zlib`; larger ones use std's encoder.
pub const limit = 16 * 1024;

const min_match = 3;
const max_match = 258;
const max_distance = 32768;

const BitWriter = struct {
    output: []u8,
    end: usize = 0,
    buffer: u64 = 0,
    count: u6 = 0,

    inline fn write(self: *BitWriter, value: u32, width: u6) void {
        self.buffer |= @as(u64, value) << self.count;
        self.count += width;
        while (self.count >= 8) {
            self.output[self.end] = @truncate(self.buffer);
            self.end += 1;
            self.buffer >>= 8;
            self.count -= 8;
        }
    }

    /// A Huffman code, most significant bit first.
    inline fn code(self: *BitWriter, value: u32, width: u5) void {
        self.write(@bitReverse(value) >> @intCast(32 - @as(u6, width)), width);
    }

    fn flush(self: *BitWriter) void {
        if (self.count > 0) self.write(0, 8 - (self.count & 7));
    }
};

fn literal(writer: *BitWriter, symbol: u32) void {
    if (symbol < 144) {
        writer.code(0x30 + symbol, 8);
    } else if (symbol < 256) {
        writer.code(0x190 + symbol - 144, 9);
    } else if (symbol < 280) {
        writer.code(symbol - 256, 7);
    } else writer.code(0xC0 + symbol - 280, 8);
}

fn match(writer: *BitWriter, length: u32, distance: u32) void {
    if (length == max_match) {
        literal(writer, 285);
    } else {
        const value = length - min_match;
        if (value < 8) {
            literal(writer, 257 + value);
        } else {
            const bits: u5 = @intCast(31 - @clz(value));
            literal(writer, 257 + 4 * (@as(u32, bits) - 1) + ((value >> (bits - 2)) & 3));
            writer.write(value & ((@as(u32, 1) << (bits - 2)) - 1), bits - 2);
        }
    }
    const value = distance - 1;
    if (value < 4) {
        writer.code(value, 5);
    } else {
        const bits: u5 = @intCast(31 - @clz(value));
        writer.code(2 * @as(u32, bits) + ((value >> (bits - 1)) & 1), 5);
        writer.write(value & ((@as(u32, 1) << (bits - 1)) - 1), bits - 1);
    }
}

fn hash(comptime table_bits: comptime_int, bytes: []const u8, at: usize) usize {
    const word: u32 = @as(u32, bytes[at]) | @as(u32, bytes[at + 1]) << 8 | @as(u32, bytes[at + 2]) << 16;
    return (word *% 0x9E3779B1) >> (32 - table_bits);
}

/// Length of the common prefix of bytes[start..] and bytes[at..], at most
/// `longest`, eight bytes at a time.
inline fn matchLength(bytes: []const u8, start: usize, at: usize, longest: usize) usize {
    var length: usize = 0;
    while (length + 8 <= longest) {
        const a = unaligned.load(u64, bytes[start + length ..][0..8]);
        const b = unaligned.load(u64, bytes[at + length ..][0..8]);
        const difference = a ^ b;
        if (difference != 0) return length + @ctz(difference) / 8;
        length += 8;
    }
    while (length < longest and bytes[start + length] == bytes[at + length]) length += 1;
    return length;
}

/// zlib data (header, one fixed-Huffman DEFLATE block, Adler-32) for
/// `bytes`, which must be at most `limit` long.
pub fn zlib(allocator: Allocator, bytes: []const u8) ![]u8 {
    std.debug.assert(bytes.len <= limit);
    return encode(u16, 12, allocator, bytes);
}

/// The same encoder for inputs of any size (page content streams): greedy
/// matching over a larger hash table. Several times faster than
/// std.compress.flate; the fixed code costs some ratio on large inputs.
pub fn zlibLarge(allocator: Allocator, bytes: []const u8) ![]u8 {
    if (bytes.len <= limit) return zlib(allocator, bytes);
    return encode(u32, 13, allocator, bytes);
}

fn encode(comptime Position: type, comptime table_bits: comptime_int, allocator: Allocator, bytes: []const u8) ![]u8 {
    // Literals take at most 9 bits each.
    const bound = bytes.len + bytes.len / 8 + 16;
    const output = (allocator.rawAlloc(bound, .of(u8), @returnAddress()) orelse return error.OutOfMemory)[0..bound];
    errdefer allocator.free(output);
    output[0] = 0x78;
    output[1] = 0x01;
    var writer = BitWriter{ .output = output, .end = 2 };
    writer.write(3, 3); // final block, fixed codes
    // Positions plus one (zero: empty). The small table lives on the stack.
    const on_stack = Position == u16;
    var stack_heads: [if (on_stack) 1 << table_bits else 0]Position = undefined;
    const heads: []Position = if (on_stack) &stack_heads else try allocator.alloc(Position, 1 << table_bits);
    defer if (!on_stack) allocator.free(heads);
    @memset(heads, 0);
    var at: usize = 0;
    while (at < bytes.len) {
        if (at + min_match <= bytes.len) {
            const slot = hash(table_bits, bytes, at);
            const candidate = heads[slot];
            heads[slot] = @intCast(at + 1);
            if (candidate != 0) {
                const start = candidate - 1;
                const distance = at - start;
                if (distance <= max_distance) {
                    const longest = @min(max_match, bytes.len - at);
                    const length = matchLength(bytes, start, at, longest);
                    if (length >= min_match) {
                        match(&writer, @intCast(length), @intCast(distance));
                        // Index the positions the match covers.
                        var covered = at + 1;
                        while (covered < at + length and covered + min_match <= bytes.len) : (covered += 1) heads[hash(table_bits, bytes, covered)] = @intCast(covered + 1);
                        at += length;
                        continue;
                    }
                }
            }
        }
        literal(&writer, bytes[at]);
        at += 1;
    }
    literal(&writer, 256);
    writer.flush();
    std.mem.writeInt(u32, output[writer.end..][0..4], std.hash.Adler32.hash(bytes), .big);
    const length = writer.end + 4;
    if (allocator.remap(output, length)) |shrunk| return shrunk;
    const exact = try allocator.dupe(u8, output[0..length]);
    allocator.free(output);
    return exact;
}

fn roundTrip(data: []const u8) !void {
    try roundTripWith(zlib, data);
}

fn roundTripWith(comptime compress: fn (Allocator, []const u8) anyerror![]u8, data: []const u8) !void {
    const allocator = std.testing.allocator;
    const compressed = try compress(allocator, data);
    defer allocator.free(compressed);
    const decoded = try @import("inflate.zig").zlib(allocator, compressed, data.len);
    defer allocator.free(decoded);
    try std.testing.expectEqualSlices(u8, data, decoded);
    // The standard library's decoder agrees.
    var input: std.Io.Reader = .fixed(compressed);
    var window: [std.compress.flate.max_window_len]u8 = undefined;
    var decompressor: std.compress.flate.Decompress = .init(&input, .zlib, &window);
    const again = try decompressor.reader.allocRemaining(allocator, .unlimited);
    defer allocator.free(again);
    try std.testing.expectEqualSlices(u8, data, again);
}

test "fixed-code zlib round trips text, runs, noise and every length range" {
    try roundTrip("");
    try roundTrip("a");
    try roundTrip("abcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabc");
    try roundTrip("/Tx BMC q BT 0 0 0 rg /Helv 12 Tf 2 4 Td (Benchmark value) Tj ET Q EMC");
    var data: [limit]u8 = undefined;
    var state: u32 = 7;
    for (&data, 0..) |*byte, index| {
        state = state *% 1103515245 +% 12345;
        byte.* = if (index % 1000 < 500) @truncate(state >> 16) else "q 1 0 0 1 0 0 cm BT /F1 12 Tf (x) Tj ET Q\n"[index % 41];
    }
    try roundTrip(&data);
    @memset(data[0..5000], 'z');
    try roundTrip(&data);
    for ([_]usize{ 3, 4, 10, 11, 12, 13, 18, 34, 66, 130, 227, 257, 258, 259, 600 }) |run| {
        var buffer: [1200]u8 = undefined;
        for (buffer[0..run], 0..) |*byte, index| byte.* = @truncate(index * 7 + 3);
        @memcpy(buffer[run..][0..run], buffer[0..run]);
        try roundTrip(buffer[0 .. 2 * run]);
    }
}

test "large-input encoder round trips content larger than 64 KiB and matches at long distances" {
    const allocator = std.testing.allocator;
    const data = try allocator.alloc(u8, 300 * 1024 + 17);
    defer allocator.free(data);
    var state: u32 = 11;
    for (data, 0..) |*byte, index| {
        state = state *% 1103515245 +% 12345;
        byte.* = if (index % 7000 < 900) @truncate(state >> 16) else "0.5 0.4 0.6 rg\n10 20 30 20 re\nf\n"[index % 31];
    }
    try roundTripWith(zlibLarge, data);
    try roundTripWith(zlibLarge, data[0..100]);
    @memset(data, 'q');
    try roundTripWith(zlibLarge, data);
}
