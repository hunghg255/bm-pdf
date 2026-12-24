//! A table-driven zlib/DEFLATE decoder that writes straight into one output
//! buffer. std.compress.flate streams through std.Io readers a few bits per
//! call; PDF streams are decoded whole, so a direct decoder is several times
//! faster. The table entries and the fast loop follow libdeflate's design:
//! an entry holds everything needed to act on its symbol, and the next entry
//! is loaded before the current match is copied. Callers fall back to std.compress.flate when this one reports an
//! error, so its error cases only need to be conservative, not identical.
const std = @import("std");
const unaligned = @import("unaligned.zig");
const Allocator = std.mem.Allocator;

pub const Error = error{ InvalidFlateStream, DecodedStreamTooLarge, OutOfMemory };

// Entry layout. Bits 0..7: input bits to drop (code plus extra bits; for a
// link, the first-level bits). Bits 8..11: the code's own bits (for a link,
// its subtable's index bits). Bits 16..30: literal, length or distance base,
// or subtable offset. Everything but literals, lengths and distances is
// `special`: a link, the end of the block, or an invalid code.
const literal_flag: u32 = 1 << 31;
const special_flag: u32 = 1 << 15;
const link_flag: u32 = 1 << 14;
const end_flag: u32 = 1 << 13;
const invalid_entry: u32 = special_flag;

/// `first_bits` is the most a first level is indexed by, and `symbols` holds
/// each symbol's entry without its code length.
fn Table(comptime first_bits: comptime_int, comptime capacity: comptime_int, comptime symbols: []const u32) type {
    return struct {
        entries: [capacity]u32 = undefined,
        /// Index bits of the first level.
        bits: u6 = first_bits,

        const Self = @This();

        inline fn make(symbol: usize, length: usize, used: usize) u32 {
            const width: u32 = @intCast(length - used);
            return symbols[symbol] + (width << 8) + width;
        }

        inline fn link(start: usize, bits: usize) u32 {
            return special_flag | link_flag | (@as(u32, @intCast(start)) << 16) | (@as(u32, @intCast(bits)) << 8) | first_bits;
        }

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
                entries[code] = make(sorted[index], length, 0);
                index += 1;
                if (code == end - 1) {
                    // The last code: a first level this wide covers all.
                    self.bits = @intCast(length);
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
            self.bits = first_bits;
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
                    entries[prefix] = link(start, bits);
                }
                const entry = make(sorted[index], length, first_bits);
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
            self.bits = first_bits;
            // A complete code writes every first-level slot.
            if (left != 0) @memset(self.entries[0 .. 1 << first_bits], invalid_entry);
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
                    @memset(self.entries[used .. used + size], invalid_entry);
                    self.entries[prefix] = link(used, bits);
                    used += size;
                }
            }
            for (lengths, 0..) |length, symbol| {
                if (length == 0) continue;
                const reversed: usize = reverse(next[length], length);
                next[length] += 1;
                if (length <= first_bits) {
                    const entry = make(symbol, length, 0);
                    var slot = reversed;
                    while (slot < (1 << first_bits)) : (slot += @as(usize, 1) << @intCast(length)) self.entries[slot] = entry;
                } else {
                    const entry = make(symbol, length, first_bits);
                    const parent = self.entries[reversed & ((1 << first_bits) - 1)];
                    const base: usize = (parent >> 16) & 0x7fff;
                    const bits: u5 = @intCast((parent >> 8) & 0xf);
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

const length_base = [29]u16{ 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258 };
const length_extra = [29]u8{ 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0 };
const distance_base = [30]u16{ 1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577 };
const distance_extra = [30]u8{ 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13 };

const literal_symbols = blk: {
    var symbols: [288]u32 = @splat(invalid_entry);
    for (0..256) |symbol| symbols[symbol] = literal_flag | (symbol << 16);
    symbols[256] = special_flag | end_flag;
    for (length_base, length_extra, 257..) |base, extra, symbol| symbols[symbol] = (@as(u32, base) << 16) | extra;
    break :blk symbols;
};
const distance_symbols = blk: {
    var symbols: [30]u32 = undefined;
    for (distance_base, distance_extra, 0..) |base, extra, symbol| symbols[symbol] = (@as(u32, base) << 16) | extra;
    break :blk symbols;
};
const code_length_symbols = blk: {
    var symbols: [19]u32 = undefined;
    for (&symbols, 0..) |*entry, symbol| entry.* = symbol << 16;
    break :blk symbols;
};

const primary_bits = 11;
const distance_primary_bits = 8;
// Complete codes fit (zlib's `enough` bounds are 2342 and 402); larger
// incomplete ones are rejected, and the caller falls back to std's decoder.
const LiteralTable = Table(primary_bits, 2400, &literal_symbols);
const DistanceTable = Table(distance_primary_bits, 1024, &distance_symbols);
const CodeLengthTable = Table(7, 128, &code_length_symbols);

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

/// Decodes one symbol and drops its code and extra bits. Returns its entry
/// and the value of its extra bits.
inline fn decodeSymbol(bits: *Bits, table: anytype) Error!struct { u32, u32 } {
    var entry = table.entries[@intCast(bits.buffer & mask(table.bits))];
    if (entry & link_flag != 0) {
        bits.drop(entry & 0xff);
        entry = table.entries[subtableSlot(entry, bits.buffer)];
    }
    if (entry & special_flag != 0 and entry & end_flag == 0) return error.InvalidFlateStream;
    const extra = extraBits(entry, bits.buffer);
    bits.drop(entry & 0xff);
    return .{ entry, extra };
}

inline fn mask(width: u32) u64 {
    return (@as(u64, 1) << @as(u6, @truncate(width))) - 1;
}

inline fn subtableSlot(entry: u32, buffer: u64) usize {
    return (entry >> 16) + @as(usize, @intCast(buffer & mask((entry >> 8) & 0xf)));
}

/// The extra bits of a length or distance entry; `buffer` starts at its code.
inline fn extraBits(entry: u32, buffer: u64) u32 {
    return @truncate((buffer & mask(entry)) >> @as(u6, @truncate(entry >> 8)));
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

test "partial decoding of a truncated stream keeps exactly the text before the cut" {
    const allocator = std.testing.allocator;
    var text: [9000]u8 = undefined;
    var prng = std.Random.DefaultPrng.init(3);
    // The space is the first of the shortest codes: all zeros, like the bits
    // supplied past the end. Few matches, whose codes would be shorter.
    for (&text) |*byte| byte.* = if (prng.random().uintLessThan(u8, 8) == 0) ' ' else ' ' + prng.random().uintLessThan(u8, 200);
    const compressed = try @import("filters.zig").compress(allocator, allocator, &text);
    defer allocator.free(compressed);
    for (1..8) |eighths| {
        const partial = try zlibPartial(allocator, compressed[0 .. compressed.len * eighths / 8], 1 << 20);
        defer allocator.free(partial);
        try std.testing.expect(partial.len > text.len * (eighths - 1) / 8 and partial.len < text.len);
        try std.testing.expectEqualSlices(u8, text[0..partial.len], partial);
    }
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
    var length_table: CodeLengthTable = undefined;
    try length_table.build(&code_lengths);
    var lengths: [320]u8 = @splat(0);
    var index: usize = 0;
    const total = literal_count + distance_count;
    while (index < total) {
        bits.refill();
        const entry, _ = try decodeSymbol(bits, &length_table);
        const symbol = entry >> 16;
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

/// Whether 16-byte vectors are single registers.
const vectors = (std.simd.suggestVectorLength(u8) orelse 0) >= 16;
/// The bytes a match is copied by.
const Chunk = if (vectors) @Vector(16, u8) else u64;

inline fn copyChunk(buffer: [*]u8, target: usize, source: usize) void {
    @as(*align(1) Chunk, @ptrCast(buffer + target)).* = @as(*align(1) const Chunk, @ptrCast(buffer + source)).*;
}

/// Copies a match; may write up to `overshoot` bytes past its end.
const overshoot = 32;
inline fn copyMatch(buffer: [*]u8, begin: usize, distance: usize, count: usize) void {
    @setRuntimeSafety(false);
    const size = @sizeOf(Chunk);
    const end = begin + count;
    var target = begin;
    if (distance >= size) {
        // Each chunk is read from bytes already written.
        while (true) {
            copyChunk(buffer, target, target - distance);
            copyChunk(buffer, target + size, target + size - distance);
            target += 2 * size;
            if (target >= end) return;
        }
    }
    if (distance == 1) {
        const word = @as(u64, buffer[begin - 1]) * 0x0101010101010101;
        while (true) {
            unaligned.store(u64, buffer[target..][0..8], word);
            unaligned.store(u64, buffer[target + 8 ..][0..8], word);
            target += 16;
            if (target >= end) return;
        }
    }
    // Overlapping words: each one makes `distance` more bytes valid.
    const step = @min(distance, 8);
    while (true) {
        unaligned.store(u64, buffer[target..][0..8], unaligned.load(u64, buffer[target - distance ..][0..8]));
        target += step;
        if (target >= end) return;
    }
}

/// The local state of the fast loop. Only the low byte of `count` counts, so
/// whole entries can be subtracted from it.
const Hold = struct {
    buffer: u64,
    count: u32,
    position: usize,

    inline fn refill(self: *Hold, input: [*]const u8) void {
        @setRuntimeSafety(false);
        self.buffer |= unaligned.load(u64, input[self.position..][0..8]) << @truncate(self.count);
        self.position += 7 - ((self.count >> 3) & 7);
        self.count |= 56;
    }

    inline fn drop(self: *Hold, entry: u32) void {
        self.buffer >>= @truncate(entry);
        self.count -%= entry;
    }
};

/// Input and output space the fast loop needs at the start of a turn: two
/// refills; two literals and a longest match.
const fast_input = 24;
const fast_output = 3 + 258 + overshoot;

fn block(allocator: Allocator, output: *std.ArrayList(u8), reader: *Bits, tables: *const Tables, limit: usize) Error!void {
    // Longest match plus the spare bytes of word-wise copies.
    const reserve = 258 + 8;
    while (true) {
        if (output.capacity - output.items.len < reserve) {
            try output.ensureUnusedCapacity(allocator, @max(reserve, output.items.len));
        }
        const space = @min(output.capacity, limit);
        if (reader.input.len >= fast_input and reader.position <= reader.input.len - fast_input and
            space >= fast_output and output.items.len <= space - fast_output)
        {
            if (try fastLoop(output, reader, tables, space - fast_output)) return;
            // Little room may be left: check again before writing more.
            continue;
        }
        // Near the end of the input, the buffer or the limit: one symbol at
        // a time, with every check.
        reader.refill();
        const entry, const extra = try decodeSymbol(reader, &tables.literals);
        // Bits past the end of the input decode to nothing.
        if (reader.exhausted()) return error.InvalidFlateStream;
        if (entry & literal_flag != 0) {
            if (output.items.len == limit) return error.DecodedStreamTooLarge;
            output.appendAssumeCapacity(@truncate(entry >> 16));
            continue;
        }
        if (entry & end_flag != 0) return;
        const count = (entry >> 16) + extra;
        reader.refill();
        const distance_entry, const distance_extra_value = try decodeSymbol(reader, &tables.distances);
        const distance = (distance_entry >> 16) + distance_extra_value;
        if (reader.exhausted()) return error.InvalidFlateStream;
        const begin = output.items.len;
        if (distance > begin) return error.InvalidFlateStream;
        if (count > limit - begin) return error.DecodedStreamTooLarge;
        output.items.len += count;
        for (output.items[begin..], output.items[begin - distance ..][0..count]) |*target, source| target.* = source;
    }
}

/// Decodes until the block ends (returns true) or the input or output is too
/// close to its end (false). `last` is the last output length to go on from.
fn fastLoop(output: *std.ArrayList(u8), reader: *Bits, tables: *const Tables, last: usize) Error!bool {
    // The hot loop of every inflate, audited instead of checked. Table
    // indexes are below 2^bits (first level) or inside the subtable `build`
    // sized and bounds-checked. A turn starts with at least 56 bits and
    // `fast_input` bytes: two literals, a length and its extra bits take at
    // most 11 + 11 + 20 bits, a distance 28, and both refills stay inside
    // the input. It writes at most `fast_output` bytes, and match sources
    // start at or after 0 because `distance <= length` is checked.
    @setRuntimeSafety(false);
    const input = reader.input.ptr;
    const last_input = reader.input.len - fast_input;
    const literals = &tables.literals.entries;
    const distances = &tables.distances.entries;
    const literal_mask = mask(tables.literals.bits);
    const distance_mask = mask(tables.distances.bits);
    const buffer = output.items.ptr;
    var length = output.items.len;
    // Local copies, so the compiler can keep them in registers: through the
    // pointers, every output write could alias them.
    var hold = Hold{ .buffer = reader.buffer, .count = reader.count, .position = reader.position };
    defer {
        output.items.len = length;
        reader.buffer = hold.buffer;
        reader.count = hold.count & 0xff;
        reader.position = hold.position;
    }
    hold.refill(input);
    var entry = literals[@intCast(hold.buffer & literal_mask)];
    while (true) {
        var saved = hold.buffer;
        hold.drop(entry);
        if (entry & literal_flag != 0) {
            buffer[length] = @truncate(entry >> 16);
            length += 1;
            entry = literals[@intCast(hold.buffer & literal_mask)];
            saved = hold.buffer;
            hold.drop(entry);
            if (entry & literal_flag != 0) {
                buffer[length] = @truncate(entry >> 16);
                length += 1;
                entry = literals[@intCast(hold.buffer & literal_mask)];
                saved = hold.buffer;
                hold.drop(entry);
                if (entry & literal_flag != 0) {
                    buffer[length] = @truncate(entry >> 16);
                    length += 1;
                    hold.refill(input);
                    entry = literals[@intCast(hold.buffer & literal_mask)];
                    if (hold.position <= last_input and length <= last) continue;
                    return false;
                }
            }
        }
        if (entry & special_flag != 0) {
            if (entry & link_flag != 0) {
                entry = literals[subtableSlot(entry, hold.buffer)];
                saved = hold.buffer;
                hold.drop(entry);
                if (entry & literal_flag != 0) {
                    buffer[length] = @truncate(entry >> 16);
                    length += 1;
                    hold.refill(input);
                    entry = literals[@intCast(hold.buffer & literal_mask)];
                    if (hold.position <= last_input and length <= last) continue;
                    return false;
                }
            }
            if (entry & end_flag != 0) return true;
            if (entry & special_flag != 0) return error.InvalidFlateStream;
        }
        const count = (entry >> 16) + extraBits(entry, saved);
        if (hold.count & 0xff < 28) hold.refill(input);
        entry = distances[@intCast(hold.buffer & distance_mask)];
        if (entry & special_flag != 0) {
            if (entry & link_flag == 0) return error.InvalidFlateStream;
            hold.drop(entry & 0xff);
            entry = distances[subtableSlot(entry, hold.buffer)];
            if (entry & special_flag != 0) return error.InvalidFlateStream;
        }
        const distance = (entry >> 16) + extraBits(entry, hold.buffer);
        hold.drop(entry);
        if (distance > length) return error.InvalidFlateStream;
        // Loaded before the copy: the two do not depend on each other.
        hold.refill(input);
        entry = literals[@intCast(hold.buffer & literal_mask)];
        copyMatch(buffer, length, distance, count);
        length += count;
        if (hold.position > last_input or length > last) return false;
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

test "inflate stays inside its buffer when matches end near the capacity" {
    // Long matches and few literals: the output grows many times, and the
    // fast loop stops at every distance from the end of the buffer.
    const allocator = std.testing.allocator;
    const filters = @import("filters.zig");
    var data: [60000]u8 = undefined;
    for ([_]usize{ 1, 2, 3, 7, 8, 9, 15, 16, 17, 40, 300 }) |period| {
        for (&data, 0..) |*byte, index| byte.* = @truncate((index % period) *% 37 +% index / 5000);
        for (0..40) |cut| {
            const compressed = try filters.compress(allocator, allocator, data[0 .. data.len - cut * 7]);
            defer allocator.free(compressed);
            const decoded = try zlib(allocator, compressed, 1 << 20);
            defer allocator.free(decoded);
            try std.testing.expectEqualSlices(u8, data[0 .. data.len - cut * 7], decoded);
        }
    }
}

test "inflate rejects bad headers, checksums and codes" {
    const allocator = std.testing.allocator;
    try std.testing.expectError(error.InvalidFlateStream, zlib(allocator, &.{ 0x79, 0x9c, 0x03, 0x00 }, 16));
    try std.testing.expectError(error.InvalidFlateStream, zlib(allocator, &.{ 0x78, 0x01, 0x01, 0x03, 0x00, 0xfc, 0xff, 'a', 'b', 'c', 0x02, 0x4d, 0x01, 0x28 }, 16));
    try std.testing.expectError(error.InvalidFlateStream, zlib(allocator, &.{ 0x78, 0x01, 0x07, 0x00 }, 16));
}

/// Adler-32 over columns: each 16-bit lane adds up one byte position of
/// successive chunks, so a chunk costs a few additions and no multiplication.
/// Without vector instructions a lane is a quarter of a 64-bit integer.
fn adler32(data: []const u8) u32 {
    const modulus = 65521;
    const width = if (vectors) 16 else 8;
    // The most chunks a 16-bit lane of `later` holds: 255 * 23 * 22 / 2.
    const most = 23;
    // Reducing after this many bytes keeps the sums below 2^32 (zlib's NMAX).
    const run = 5552 / (width * most) * (width * most);
    var a: u32 = 1;
    var b: u32 = 0;
    var rest = data;
    while (rest.len > 0) {
        const length = @min(rest.len, run);
        var index: usize = 0;
        while (length - index >= width) {
            const chunks: usize = @min((length - index) / width, most);
            const sum, const weighted, const later = columns(rest[index..].ptr, chunks);
            // A byte counts once for itself and every byte after it.
            b += a * @as(u32, @intCast(chunks * width)) + later * width + weighted;
            a += sum;
            index += chunks * width;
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

/// The sum of `count` chunks' bytes, the sum weighted by each byte's distance
/// from the end of its chunk, and the sum of every chunk's bytes times the
/// number of chunks after it.
inline fn columns(data: [*]const u8, count: usize) struct { u32, u32, u32 } {
    @setRuntimeSafety(false);
    if (vectors) {
        const Lanes = @Vector(16, u16);
        const Wide = @Vector(16, u32);
        var sums: Lanes = @splat(0);
        var later: Lanes = @splat(0);
        for (0..count) |index| {
            later +%= sums;
            sums +%= @as(Lanes, @as(*align(1) const @Vector(16, u8), @ptrCast(data + index * 16)).*);
        }
        const weights: Wide = .{ 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1 };
        return .{ @reduce(.Add, @as(Wide, sums)), @reduce(.Add, @as(Wide, sums) * weights), @reduce(.Add, @as(Wide, later)) };
    }
    // Bytes 0, 2, 4, 6 of a word and bytes 1, 3, 5, 7.
    const lanes = 0x00ff00ff00ff00ff;
    var sums = [2]u64{ 0, 0 };
    var later = [2]u64{ 0, 0 };
    for (0..count) |index| {
        const word = unaligned.load(u64, data[index * 8 ..][0..8]);
        later[0] += sums[0];
        later[1] += sums[1];
        sums[0] += word & lanes;
        sums[1] += (word >> 8) & lanes;
    }
    var totals = [3]u32{ 0, 0, 0 };
    inline for (0..8) |byte| {
        const shift = byte / 2 * 16;
        const sum: u32 = @as(u16, @truncate(sums[byte % 2] >> shift));
        totals[0] += sum;
        totals[1] += sum * @as(u32, 8 - byte);
        totals[2] += @as(u16, @truncate(later[byte % 2] >> shift));
    }
    return .{ totals[0], totals[1], totals[2] };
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

/// The entry the table gives for the next 15 input bits, and the bits of its
/// code before the subtable.
fn lookup(table: anytype, pattern: u64) ?[2]u32 {
    const entry = table.entries[@intCast(pattern & mask(table.bits))];
    if (entry & link_flag == 0) return if (entry == invalid_entry) null else .{ entry, 0 };
    const long = table.entries[subtableSlot(entry, pattern >> @intCast(entry & 0xff))];
    return if (long == invalid_entry) null else .{ long, entry & 0xff };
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
            try compareBuilders(DistanceTable, &general, &complete, lengths[0..30]);
        } else {
            var general: LiteralTable = undefined;
            var complete: LiteralTable = undefined;
            compareBuilders(LiteralTable, &general, &complete, lengths[0..288]) catch |err| {
                // Codes too long for the table's capacity fail in both.
                if (err != error.InvalidFlateStream) return err;
            };
        }
    }
}

fn compareBuilders(comptime T: type, general: *T, complete: *T, lengths: []const u8) !void {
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
        const expected = lookup(general, pattern);
        const actual = lookup(complete, pattern);
        try std.testing.expectEqual(expected, actual);
        try std.testing.expect(expected != null);
    }
}
