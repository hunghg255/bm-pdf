//! A table-driven zlib/DEFLATE decoder that writes straight into one output
//! buffer. std.compress.flate streams through std.Io readers a few bits per
//! call; PDF streams are decoded whole, so a direct decoder is several times
//! faster. Callers fall back to std.compress.flate when this one reports an
//! error, so its error cases only need to be conservative, not identical.
const std = @import("std");
const unaligned = @import("unaligned.zig");
const Allocator = std.mem.Allocator;

pub const Error = error{ InvalidFlateStream, DecodedStreamTooLarge, OutOfMemory };

const primary_bits = 9;
const distance_primary_bits = 7;
// Entry layout: bits 0..15 symbol (or subtable offset), 16..23 code length
// (or subtable index bits), bit 24 subtable link, bit 25 valid.
const valid_flag: u32 = 1 << 25;
const link_flag: u32 = 1 << 24;

fn Table(comptime first_bits: comptime_int, comptime capacity: comptime_int) type {
    return struct {
        entries: [capacity]u32 = undefined,

        const Self = @This();

        /// Builds the decoding table of a canonical code; rejects
        /// over-subscribed codes. Unused (incomplete) slots stay invalid.
        fn build(self: *Self, lengths: []const u8) Error!void {
            var counts: [16]u16 = @splat(0);
            for (lengths) |length| counts[length] += 1;
            counts[0] = 0;
            var left: i32 = 1;
            for (1..16) |length| {
                left = (left << 1) - counts[length];
                if (left < 0) return error.InvalidFlateStream;
            }
            if (left == 0) return self.buildComplete(lengths, &counts);
            return self.buildAny(lengths, &counts, left);
        }

        /// `build` for a complete code (every first-level slot used), the
        /// usual case: symbols sorted by code length take codes in order,
        /// so the first level is filled by doubling its filled part, and
        /// each subtable is filled as its prefix comes up (as in
        /// libdeflate). Building is most of the cost of a small stream.
        fn buildComplete(self: *Self, lengths: []const u8, counts: *const [16]u16) Error!void {
            var next: [16]u16 = undefined;
            next[1] = 0;
            for (1..15) |length| next[length + 1] = next[length] + counts[length];
            var sorted: [320]u16 = undefined;
            for (lengths, 0..) |length, symbol| if (length != 0) {
                sorted[next[length]] = @intCast(symbol);
                next[length] += 1;
            };
            const entries = &self.entries;
            var length: usize = 1;
            while (counts[length] == 0) length += 1;
            var count: usize = counts[length];
            var index: usize = 0;
            // The next code, bit-reversed (the order the decoder reads it).
            var code: usize = 0;
            var end: usize = @as(usize, 1) << @intCast(length);
            if (length <= first_bits) while (true) {
                entries[code] = valid_flag | (@as(u32, @intCast(length)) << 16) | sorted[index];
                index += 1;
                if (code == end - 1) {
                    // The last code: copy the filled part up to every
                    // remaining first-level slot.
                    while (length < first_bits) : (length += 1) {
                        @memcpy(entries[end .. 2 * end], entries[0..end]);
                        end *= 2;
                    }
                    return;
                }
                code = nextCode(code, end);
                count -= 1;
                if (count == 0) {
                    while (true) {
                        length += 1;
                        if (length <= first_bits) {
                            @memcpy(entries[end .. 2 * end], entries[0..end]);
                            end *= 2;
                        }
                        if (length > 15) return error.InvalidFlateStream;
                        count = counts[length];
                        if (count != 0) break;
                    }
                    if (length > first_bits) break;
                }
            };
            // Longer codes, through subtables under their first-level prefix.
            end = 1 << first_bits;
            var prefix: usize = std.math.maxInt(usize);
            var start: usize = 0;
            while (true) {
                if (code & ((1 << first_bits) - 1) != prefix) {
                    prefix = code & ((1 << first_bits) - 1);
                    start = end;
                    // Wide enough for every code left under this prefix.
                    var bits = length - first_bits;
                    var remainder = count;
                    while (remainder < (@as(usize, 1) << @intCast(bits))) {
                        bits += 1;
                        if (first_bits + bits > 15) return error.InvalidFlateStream;
                        remainder = (remainder << 1) + counts[first_bits + bits];
                    }
                    end = start + (@as(usize, 1) << @intCast(bits));
                    if (end > capacity) return error.InvalidFlateStream;
                    entries[prefix] = valid_flag | link_flag | (@as(u32, @intCast(bits)) << 16) | @as(u32, @intCast(start));
                }
                const entry = valid_flag | (@as(u32, @intCast(length)) << 16) | sorted[index];
                index += 1;
                var slot = start + (code >> first_bits);
                const stride = @as(usize, 1) << @intCast(length - first_bits);
                while (slot < end) : (slot += stride) entries[slot] = entry;
                if (code == (@as(usize, 1) << @intCast(length)) - 1) return;
                code = nextCode(code, @as(usize, 1) << @intCast(length));
                count -= 1;
                while (count == 0) {
                    length += 1;
                    if (length > 15) return error.InvalidFlateStream;
                    count = counts[length];
                }
            }
        }

        /// `build` for any code, complete or not.
        fn buildAny(self: *Self, lengths: []const u8, counts: *const [16]u16, left: i32) Error!void {
            var next: [16]u16 = @splat(0);
            var code: u16 = 0;
            for (1..16) |length| {
                next[length] = code;
                code = (code + counts[length]) << 1;
            }
            var longest: usize = 0;
            for (1..16) |length| if (counts[length] != 0) {
                longest = length;
            };
            // A complete code writes every first-level slot.
            if (left != 0) @memset(self.entries[0 .. 1 << first_bits], 0);
            var used: usize = 1 << first_bits;
            if (longest > first_bits) {
                // Widest code under each first-level prefix, to size subtables.
                var widest: [1 << first_bits]u8 = @splat(0);
                var scratch = next;
                for (lengths) |length| {
                    if (length == 0) continue;
                    const reversed = reverse(scratch[length], length);
                    scratch[length] += 1;
                    if (length > first_bits) {
                        const prefix = reversed & ((1 << first_bits) - 1);
                        widest[prefix] = @max(widest[prefix], length);
                    }
                }
                for (widest, 0..) |width, prefix| {
                    if (width == 0) continue;
                    const bits = width - first_bits;
                    const size = @as(usize, 1) << @intCast(bits);
                    if (used + size > capacity) return error.InvalidFlateStream;
                    @memset(self.entries[used .. used + size], 0);
                    self.entries[prefix] = valid_flag | link_flag | (@as(u32, bits) << 16) | @as(u32, @intCast(used));
                    used += size;
                }
            }
            for (lengths, 0..) |length, symbol| {
                if (length == 0) continue;
                const reversed: usize = reverse(next[length], length);
                next[length] += 1;
                const entry = valid_flag | (@as(u32, length) << 16) | @as(u32, @intCast(symbol));
                if (length <= first_bits) {
                    var slot = reversed;
                    while (slot < (1 << first_bits)) : (slot += @as(usize, 1) << @intCast(length)) self.entries[slot] = entry;
                } else {
                    const link = self.entries[reversed & ((1 << first_bits) - 1)];
                    const base: usize = link & 0xffff;
                    const bits: u5 = @intCast((link >> 16) & 0xff);
                    const sub_length: u5 = @intCast(length - first_bits);
                    var slot = reversed >> first_bits;
                    while (slot < (@as(usize, 1) << bits)) : (slot += @as(usize, 1) << sub_length) self.entries[base + slot] = entry;
                }
            }
        }
    };
}

/// The bit-reversed code after `code` among codes of `end` = 2^length:
/// one added to the reversed value.
inline fn nextCode(code: usize, end: usize) usize {
    const bit = @as(usize, 1) << @intCast(std.math.log2_int(usize, code ^ (end - 1)));
    return (code & (bit - 1)) | bit;
}

fn reverse(code: u16, length: u8) u16 {
    return @bitReverse(code) >> @intCast(16 - @as(u5, @intCast(length)));
}

// Complete codes fit (zlib's bounds are 1332 and 402); larger incomplete
// ones are rejected, and the caller falls back to std's decoder.
const LiteralTable = Table(primary_bits, 2048);
const DistanceTable = Table(distance_primary_bits, 1024);

const length_base = [29]u16{ 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258 };
const length_extra = [29]u8{ 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0 };
const distance_base = [30]u16{ 1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577 };
const distance_extra = [30]u8{ 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13 };

const Bits = struct {
    input: []const u8,
    position: usize = 0,
    buffer: u64 = 0,
    count: u32 = 0,
    /// Zero bytes supplied past the end of the input.
    overrun: usize = 0,

    inline fn refill(self: *Bits) void {
        if (self.count > 56) return;
        if (self.position + 8 <= self.input.len) {
            const word = unaligned.load(u64, self.input[self.position..][0..8]);
            self.buffer |= word << @intCast(self.count);
            self.position += (63 - self.count) >> 3;
            self.count |= 56;
            return;
        }
        while (self.count <= 56) {
            const byte: u64 = if (self.position < self.input.len) self.input[self.position] else blk: {
                self.overrun += 1;
                break :blk 0;
            };
            self.position += 1;
            self.buffer |= byte << @intCast(self.count);
            self.count += 8;
        }
    }

    inline fn peek(self: *Bits, comptime width: u6) u64 {
        return self.buffer & ((@as(u64, 1) << width) - 1);
    }

    inline fn drop(self: *Bits, width: u32) void {
        self.buffer >>= @intCast(width);
        self.count -= width;
    }

    inline fn take(self: *Bits, width: u32) u32 {
        const value: u32 = @intCast(self.buffer & ((@as(u64, 1) << @intCast(width)) - 1));
        self.drop(width);
        return value;
    }

    /// Discards the bits up to the next byte boundary and hands the unread
    /// whole bytes back to the input, so `position` is the next byte.
    fn toByte(self: *Bits) Error!void {
        self.drop(self.count & 7);
        const pending = self.count / 8;
        // Zero bytes supplied past the end must all still be unread.
        if (self.overrun > pending) return error.InvalidFlateStream;
        self.position -= pending;
        self.overrun = 0;
        self.buffer = 0;
        self.count = 0;
    }

    fn exhausted(self: *const Bits) bool {
        // Supplied zero bytes that were consumed mean the input ran out.
        return self.overrun * 8 > self.count;
    }
};

inline fn decodeSymbol(bits: *Bits, entries: []const u32, comptime first: u6) Error!u32 {
    var entry = entries[@intCast(bits.peek(first))];
    if (entry & link_flag != 0) {
        bits.drop(first);
        const width: u6 = @intCast((entry >> 16) & 0xff);
        const index = bits.buffer & ((@as(u64, 1) << width) - 1);
        entry = entries[(entry & 0xffff) + @as(usize, @intCast(index))];
        if (entry & valid_flag == 0) return error.InvalidFlateStream;
        bits.drop(((entry >> 16) & 0xff) - first);
        return entry & 0xffff;
    }
    if (entry & valid_flag == 0) return error.InvalidFlateStream;
    bits.drop((entry >> 16) & 0xff);
    return entry & 0xffff;
}

const Tables = struct {
    literals: LiteralTable,
    distances: DistanceTable,
};

var fixed_tables: Tables = undefined;
/// Each thread's tables for dynamic blocks (`zlib` does not nest). As a
/// local, safe builds would fill its 12 KiB with 0xAA on every call.
threadlocal var dynamic_tables: Tables = undefined;
var fixed_state = std.atomic.Value(u8).init(0);

fn fixedTables() *const Tables {
    if (fixed_state.load(.acquire) == 2) return &fixed_tables;
    // Racing builders write identical bytes; the flag only says "built".
    var lengths: [320]u8 = undefined;
    @memset(lengths[0..144], 8);
    @memset(lengths[144..256], 9);
    @memset(lengths[256..280], 7);
    @memset(lengths[280..288], 8);
    var tables: Tables = undefined;
    tables.literals.build(lengths[0..288]) catch unreachable;
    @memset(lengths[0..30], 5);
    tables.distances.build(lengths[0..30]) catch unreachable;
    if (fixed_state.cmpxchgStrong(0, 1, .acq_rel, .acquire) == null) {
        fixed_tables = tables;
        fixed_state.store(2, .release);
        return &fixed_tables;
    }
    while (fixed_state.load(.acquire) != 2) std.atomic.spinLoopHint();
    return &fixed_tables;
}

/// Decodes a zlib stream (header, DEFLATE data, Adler-32 trailer) into a
/// new buffer of at most `limit` bytes owned by `allocator`.
pub fn zlib(allocator: Allocator, input: []const u8, limit: usize) Error![]u8 {
    var output: std.ArrayList(u8) = .empty;
    errdefer output.deinit(allocator);
    try decodeInto(allocator, &output, input, limit, true);
    return output.toOwnedSlice(allocator);
}

/// For damaged streams: decodes as far as the data goes and ignores the
/// Adler-32 trailer, like pdf.js's (and pdf-lib's) decoder. Fails only when
/// nothing could be decoded.
pub fn zlibPartial(allocator: Allocator, input: []const u8, limit: usize) Error![]u8 {
    var output: std.ArrayList(u8) = .empty;
    errdefer output.deinit(allocator);
    decodeInto(allocator, &output, input, limit, false) catch |failure| switch (failure) {
        error.OutOfMemory, error.DecodedStreamTooLarge => return failure,
        error.InvalidFlateStream => if (output.items.len == 0) return failure,
    };
    return output.toOwnedSlice(allocator);
}

fn decodeInto(allocator: Allocator, output: *std.ArrayList(u8), input: []const u8, limit: usize, comptime check_trailer: bool) Error!void {
    if (input.len < 2) return error.InvalidFlateStream;
    if (input[0] & 0x0f != 8 or input[0] >> 4 > 7) return error.InvalidFlateStream;
    try output.ensureTotalCapacity(allocator, @min(limit, @max(input.len * 4, 1024)));
    const dynamic = &dynamic_tables;
    var bits = Bits{ .input = input, .position = 2 };
    while (true) {
        bits.refill();
        const final = bits.take(1);
        const kind = bits.take(2);
        switch (kind) {
            0 => {
                try bits.toByte();
                if (input.len - bits.position < 4) return error.InvalidFlateStream;
                const length = std.mem.readInt(u16, input[bits.position..][0..2], .little);
                const complement = std.mem.readInt(u16, input[bits.position + 2 ..][0..2], .little);
                if (length != ~complement) return error.InvalidFlateStream;
                bits.position += 4;
                if (input.len - bits.position < length) return error.InvalidFlateStream;
                if (length > limit - output.items.len) return error.DecodedStreamTooLarge;
                try output.appendSlice(allocator, input[bits.position..][0..length]);
                bits.position += length;
            },
            1 => try block(allocator, output, &bits, fixedTables(), limit),
            2 => {
                try readDynamic(&bits, dynamic);
                try block(allocator, output, &bits, dynamic, limit);
            },
            else => return error.InvalidFlateStream,
        }
        if (bits.exhausted()) return error.InvalidFlateStream;
        if (final == 1) break;
    }
    if (!check_trailer) return;
    try bits.toByte();
    if (input.len - bits.position < 4) return error.InvalidFlateStream;
    const expected = std.mem.readInt(u32, input[bits.position..][0..4], .big);
    if (adler32(output.items) != expected) return error.InvalidFlateStream;
}

test "partial decoding keeps the data before damage and ignores the trailer" {
    const allocator = std.testing.allocator;
    // "abc" stored, then a truncated Adler-32 trailer.
    const stored = [_]u8{ 0x78, 0x01, 0x01, 0x03, 0x00, 0xfc, 0xff, 'a', 'b', 'c', 0x02, 0x4d };
    try std.testing.expectError(error.InvalidFlateStream, zlib(allocator, &stored, 16));
    const partial = try zlibPartial(allocator, &stored, 16);
    defer allocator.free(partial);
    try std.testing.expectEqualStrings("abc", partial);
    try std.testing.expectError(error.InvalidFlateStream, zlibPartial(allocator, &.{ 0x78, 0x01, 0x07, 0x00 }, 16));
}

const code_length_order = [19]u8{ 16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15 };

fn readDynamic(bits: *Bits, tables: *Tables) Error!void {
    bits.refill();
    const literal_count = bits.take(5) + 257;
    const distance_count = bits.take(5) + 1;
    const length_count = bits.take(4) + 4;
    if (literal_count > 286 or distance_count > 30) return error.InvalidFlateStream;
    var code_lengths: [19]u8 = @splat(0);
    for (code_length_order[0..length_count]) |symbol| {
        bits.refill();
        code_lengths[symbol] = @intCast(bits.take(3));
    }
    var length_table: Table(7, 128) = undefined;
    try length_table.build(&code_lengths);
    var lengths: [320]u8 = @splat(0);
    var index: usize = 0;
    const total = literal_count + distance_count;
    while (index < total) {
        bits.refill();
        const symbol = try decodeSymbol(bits, &length_table.entries, 7);
        switch (symbol) {
            0...15 => {
                lengths[index] = @intCast(symbol);
                index += 1;
            },
            16, 17, 18 => {
                const repeat: usize, const value: u8 = switch (symbol) {
                    16 => blk: {
                        if (index == 0) return error.InvalidFlateStream;
                        break :blk .{ 3 + bits.take(2), lengths[index - 1] };
                    },
                    17 => .{ 3 + bits.take(3), 0 },
                    else => .{ 11 + bits.take(7), 0 },
                };
                if (repeat > total - index) return error.InvalidFlateStream;
                @memset(lengths[index .. index + repeat], value);
                index += repeat;
            },
            else => return error.InvalidFlateStream,
        }
        if (bits.exhausted()) return error.InvalidFlateStream;
    }
    if (lengths[256] == 0) return error.InvalidFlateStream;
    try tables.literals.build(lengths[0..literal_count]);
    try tables.distances.build(lengths[literal_count..total]);
}

fn block(allocator: Allocator, output: *std.ArrayList(u8), reader: *Bits, tables: *const Tables, limit: usize) Error!void {
    // A local copy, so the compiler can keep it in registers: through the
    // pointer, every output write could alias it.
    var local = reader.*;
    defer reader.* = local;
    const bits = &local;
    // The hot loop of every inflate, audited instead of checked: table
    // indexes are below 2^bits (first level) or inside the subtable `build`
    // sized and bounds-checked; writes stay below `room`, which keeps a
    // longest match plus eight spare bytes inside the capacity; match
    // sources start at or after 0 because `distance <= begin` is checked.
    @setRuntimeSafety(false);
    const literals: []const u32 = &tables.literals.entries;
    const distances: []const u32 = &tables.distances.entries;
    // Longest match plus the spare bytes of word-wise copies.
    const reserve = 258 + 8;
    var buffer = output.allocatedSlice();
    var length = output.items.len;
    defer output.items.len = length;
    while (true) {
        if (buffer.len - length < reserve) {
            output.items.len = length;
            try output.ensureUnusedCapacity(allocator, @max(reserve, length));
            buffer = output.allocatedSlice();
        }
        // Writes below `room` need no capacity check.
        const room = buffer.len - reserve;
        // At most two literals per refill: a refill leaves at least 56 bits
        // and a code takes at most 15.
        bits.refill();
        var symbol = try decodeSymbol(bits, literals, primary_bits);
        if (symbol < 256) {
            if (length == limit) return error.DecodedStreamTooLarge;
            buffer[length] = @intCast(symbol);
            length += 1;
            if (length > room) continue;
            symbol = try decodeSymbol(bits, literals, primary_bits);
            if (symbol < 256) {
                if (length == limit) return error.DecodedStreamTooLarge;
                buffer[length] = @intCast(symbol);
                length += 1;
                continue;
            }
        }
        if (symbol == 256) return;
        const code = symbol - 257;
        if (code >= 29) return error.InvalidFlateStream;
        // At least 26 bits remain: a length code's extra bits take 5.
        const count = length_base[code] + bits.take(length_extra[code]);
        bits.refill();
        const distance_code = try decodeSymbol(bits, distances, distance_primary_bits);
        if (distance_code >= 30) return error.InvalidFlateStream;
        const distance = distance_base[distance_code] + bits.take(distance_extra[distance_code]);
        if (bits.exhausted()) return error.InvalidFlateStream;
        const begin = length;
        if (distance > begin) return error.InvalidFlateStream;
        if (count > limit - begin) return error.DecodedStreamTooLarge;
        length = begin + count;
        if (distance >= 8) {
            // Each word is read from bytes already written.
            var at: usize = 0;
            while (at < count) : (at += 8) {
                const word = unaligned.load(u64, buffer[begin - distance + at ..][0..8]);
                unaligned.store(u64, buffer[begin + at ..][0..8], word);
            }
        } else if (distance == 1) {
            @memset(buffer[begin..][0..count], buffer[begin - 1]);
        } else {
            for (begin..begin + count) |at| buffer[at] = buffer[at - distance];
        }
    }
}

fn roundTrip(data: []const u8, fast: bool) !void {
    const allocator = std.testing.allocator;
    const filters = @import("filters.zig");
    const compressed = if (fast) try filters.compressFast(allocator, allocator, data) else try filters.compress(allocator, allocator, data);
    defer allocator.free(compressed);
    const decoded = try zlib(allocator, compressed, data.len);
    defer allocator.free(decoded);
    try std.testing.expectEqualSlices(u8, data, decoded);
    try std.testing.expectError(error.DecodedStreamTooLarge, zlib(allocator, compressed, data.len -| 1));
    // Every truncation fails cleanly.
    for (0..compressed.len) |end| {
        if (zlib(allocator, compressed[0..end], data.len)) |result| {
            allocator.free(result);
            return error.TestUnexpectedResult;
        } else |_| {}
    }
}

test "inflate round-trips std's deflate output (fixed, dynamic and stored blocks)" {
    var prng = std.Random.DefaultPrng.init(7);
    const random = prng.random();
    var text: [20000]u8 = undefined;
    for (&text, 0..) |*byte, index| byte.* = "the quick brown fox jumps over the lazy dog "[index % 44] ^ @as(u8, if (random.uintLessThan(u8, 20) == 0) 1 else 0);
    try roundTrip(&text, false);
    try roundTrip(&text, true);
    try roundTrip("a", false);
    var noise: [3000]u8 = undefined;
    random.bytes(&noise);
    try roundTrip(&noise, false);
    const stored = [_]u8{ 0x78, 0x01, 0x01, 0x03, 0x00, 0xfc, 0xff, 'a', 'b', 'c', 0x02, 0x4d, 0x01, 0x27 };
    const decoded = try zlib(std.testing.allocator, &stored, 16);
    defer std.testing.allocator.free(decoded);
    try std.testing.expectEqualStrings("abc", decoded);
}

test "inflate rejects bad headers, checksums and codes" {
    const allocator = std.testing.allocator;
    try std.testing.expectError(error.InvalidFlateStream, zlib(allocator, &.{ 0x79, 0x9c, 0x03, 0x00 }, 16));
    try std.testing.expectError(error.InvalidFlateStream, zlib(allocator, &.{ 0x78, 0x01, 0x01, 0x03, 0x00, 0xfc, 0xff, 'a', 'b', 'c', 0x02, 0x4d, 0x01, 0x28 }, 16));
    try std.testing.expectError(error.InvalidFlateStream, zlib(allocator, &.{ 0x78, 0x01, 0x07, 0x00 }, 16));
}

/// Adler-32, sixteen bytes per step.
fn adler32(data: []const u8) u32 {
    const modulus = 65521;
    // The most bytes before the sums must be reduced (zlib's NMAX).
    const run = 5552 / 16 * 16;
    const weights: @Vector(16, u32) = .{ 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1 };
    var a: u32 = 1;
    var b: u32 = 0;
    var rest = data;
    while (rest.len > 0) {
        const length = @min(rest.len, run);
        var index: usize = 0;
        while (index + 16 <= length) : (index += 16) {
            const chunk: @Vector(16, u32) = @as(@Vector(16, u8), rest[index..][0..16].*);
            b += a * 16 + @reduce(.Add, chunk * weights);
            a += @reduce(.Add, chunk);
        }
        for (rest[index..length]) |byte| {
            a += byte;
            b += a;
        }
        a %= modulus;
        b %= modulus;
        rest = rest[length..];
    }
    return (b << 16) | a;
}

test "adler32 matches the standard library at every length" {
    var data: [20000]u8 = undefined;
    var state: u32 = 12345;
    for (&data) |*byte| {
        state = state *% 1103515245 +% 12345;
        byte.* = @truncate(state >> 16);
    }
    for ([_]usize{ 0, 1, 15, 16, 17, 255, 5551, 5552, 5553, 11104, 20000 }) |length| {
        try std.testing.expectEqual(std.hash.Adler32.hash(data[0..length]), adler32(data[0..length]));
    }
    @memset(&data, 255);
    try std.testing.expectEqual(std.hash.Adler32.hash(&data), adler32(&data));
}

/// The symbol and code length the table gives for the next 15 input bits.
fn lookup(entries: []const u32, comptime first: u6, pattern: u64) ?[2]u32 {
    var entry = entries[@intCast(pattern & ((@as(u64, 1) << first) - 1))];
    if (entry & valid_flag == 0) return null;
    if (entry & link_flag != 0) {
        const width: u6 = @intCast((entry >> 16) & 0xff);
        entry = entries[(entry & 0xffff) + @as(usize, @intCast((pattern >> first) & ((@as(u64, 1) << width) - 1)))];
        if (entry & valid_flag == 0) return null;
    }
    return .{ entry & 0xffff, (entry >> 16) & 0xff };
}

test "complete-code tables decode like the general builder" {
    var prng = std.Random.DefaultPrng.init(11);
    const random = prng.random();
    for (0..400) |round| {
        // A random complete code: split random leaves of a full binary tree.
        const symbols: usize = if (round % 3 == 0) 30 else 288;
        const target = 2 + random.uintLessThan(usize, symbols - 1);
        var depths: [288]u8 = undefined;
        depths[0] = 0;
        var leaves: usize = 1;
        while (leaves < target) {
            const pick = random.uintLessThan(usize, leaves);
            if (depths[pick] >= 15) continue;
            depths[pick] += 1;
            depths[leaves] = depths[pick];
            leaves += 1;
        }
        var lengths: [288]u8 = @splat(0);
        var order: [288]u16 = undefined;
        for (&order, 0..) |*slot, index| slot.* = @intCast(index);
        random.shuffle(u16, order[0..symbols]);
        for (depths[0..leaves], 0..) |depth, index| lengths[order[index]] = depth;
        if (symbols == 30) {
            var general: DistanceTable = undefined;
            var complete: DistanceTable = undefined;
            try compareBuilders(DistanceTable, distance_primary_bits, &general, &complete, lengths[0..30]);
        } else {
            var general: LiteralTable = undefined;
            var complete: LiteralTable = undefined;
            compareBuilders(LiteralTable, primary_bits, &general, &complete, lengths[0..288]) catch |err| {
                // Codes too long for the table's capacity fail in both.
                if (err != error.InvalidFlateStream) return err;
            };
        }
    }
}

fn compareBuilders(comptime T: type, comptime first: u6, general: *T, complete: *T, lengths: []const u8) !void {
    var counts: [16]u16 = @splat(0);
    for (lengths) |length| counts[length] += 1;
    counts[0] = 0;
    const any = general.buildAny(lengths, &counts, 0);
    const fast = complete.buildComplete(lengths, &counts);
    if (any) |_| {} else |err| {
        try std.testing.expectError(err, fast);
        return err;
    }
    try fast;
    var pattern: u64 = 0;
    while (pattern < 1 << 15) : (pattern += 1) {
        const expected = lookup(&general.entries, first, pattern);
        const actual = lookup(&complete.entries, first, pattern);
        try std.testing.expectEqual(expected, actual);
        try std.testing.expect(expected != null);
    }
}
