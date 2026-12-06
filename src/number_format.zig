//! Fast `{d}` formatting for f64 values in content streams. Numbers with up
//! to 9 decimals whose shortest decimal form is found by scaling are written
//! directly; everything else falls back to std's shortest round-trip
//! formatting, so the output is byte-identical to `{d}`.
const std = @import("std");

const powers = [_]f64{ 1, 1e1, 1e2, 1e3, 1e4 };
const limit: f64 = 9007199254740992; // 2^53

/// Longest text `format` can produce.
pub const max_length = std.fmt.float.bufferSize(.decimal, f64);

pub fn write(writer: *std.Io.Writer, value: f64) std.Io.Writer.Error!void {
    // Formatted straight into the writer's buffer when it has room (a
    // `max_length` stack buffer costs a fill per call in safe builds).
    if (writer.buffer.len - writer.end >= max_length) {
        writer.end += format(writer.buffer[writer.end..][0..max_length], value);
        return;
    }
    const buffer = &fallback_buffer;
    return writer.writeAll(buffer[0..format(buffer, value)]);
}

/// `write`'s buffer when the writer has no room (`writeAll` copies out of it
/// before any other number is formatted on this thread).
threadlocal var fallback_buffer: [max_length]u8 = undefined;

/// Writes `value` as `{d}` would into `buffer`; returns the length.
pub fn format(buffer: *[max_length]u8, value: f64) usize {
    if (value == 0 and !std.math.signbit(value)) {
        buffer[0] = '0';
        return 1;
    }
    if (value == 0) {
        @memcpy(buffer[0..2], "-0");
        return 2;
    }
    if (!(@abs(value) < 1e15) or @abs(value) < 1e-6) return (std.fmt.bufPrint(buffer, "{d}", .{value}) catch unreachable).len;
    return formatSmall(buffer[0..small_length], value);
}

/// Longest text `formatSmall` writes, spare bytes of its fixed-size moves
/// included.
pub const small_length = 48;

/// `format` for a value of magnitude in [1e-6, 1e15) (at most 6 zeros after
/// the point, then at most 17 digits).
pub fn formatSmall(buffer: *[small_length]u8, value: f64) usize {
    if (@abs(value) < limit and @trunc(value) == value) {
        // Integers, the most common case: small ones without a digit loop.
        const magnitude: u64 = @intFromFloat(@abs(value));
        const sign: usize = @intFromBool(value < 0);
        buffer[0] = '-';
        if (magnitude < 10) {
            buffer[sign] = '0' + @as(u8, @intCast(magnitude));
            return sign + 1;
        }
        if (magnitude < 100) {
            buffer[sign..][0..2].* = pairs[@intCast(magnitude * 2)..][0..2].*;
            return sign + 2;
        }
        if (magnitude < 1000) {
            buffer[sign] = '0' + @as(u8, @intCast(magnitude / 100));
            buffer[sign + 1 ..][0..2].* = pairs[@intCast((magnitude % 100) * 2)..][0..2].*;
            return sign + 3;
        }
        return formatScaled(buffer, value, 0);
    }
    // Few decimals: exact by scaling. A value with d <= 4 decimals passes
    // the 4-decimal check too (its scaled value is then a multiple of
    // 10^(4 - d)), so one check finds them all and the trailing zeros give
    // d. Otherwise the shortest round-trip digits, laid out as `{d}` does.
    const scaled = @round(value * 1e4);
    // Below 2^50 the scaled product is within a quarter of the exact one,
    // so it rounds to the same integer the d-decimal check would find.
    if (@abs(scaled) < 0x1p50) {
        if (scaled / 1e4 == value) return formatFraction(buffer, scaled);
        return formatShortest(buffer, value);
    }
    inline for (powers[1..5], 1..) |power, decimals| {
        const candidate = @round(value * power);
        if (@abs(candidate) < limit and candidate / power == value) return formatScaled(buffer, candidate, decimals);
    }
    return formatShortest(buffer, value);
}

/// `scaled` / 10^4 with its trailing zero decimals dropped (`scaled` is not
/// a multiple of 10^4).
fn formatFraction(buffer: *[small_length]u8, scaled: f64) usize {
    var magnitude: u64 = @intFromFloat(@abs(scaled));
    var fraction = magnitude % 10000;
    magnitude /= 10000;
    var decimals: usize = 4;
    while (fraction % 10 == 0) {
        fraction /= 10;
        decimals -= 1;
    }
    var digits: [64]u8 = undefined;
    var at: usize = 32;
    for (0..decimals) |_| {
        at -= 1;
        digits[at] = '0' + @as(u8, @intCast(fraction % 10));
        fraction /= 10;
    }
    at -= 1;
    digits[at] = '.';
    at = digitsBefore(&digits, at, magnitude);
    if (scaled < 0) {
        at -= 1;
        digits[at] = '-';
    }
    buffer[0..32].* = digits[at..][0..32].*;
    return 32 - at;
}

fn formatShortest(buffer: *[small_length]u8, value: f64) usize {
    const float = std.fmt.float;
    const decimal = float.binaryToDecimal(u64, @bitCast(value), std.math.floatMantissaBits(f64), std.math.floatExponentBits(f64), false, &float.Backend64_TablesFull);
    // Digits right-aligned ending at 24 (at most 17 of them), with room
    // after for the fixed-size moves below.
    var digits: [48]u8 = undefined;
    const start = digitsBefore(&digits, 24, decimal.mantissa);
    const count = 24 - start;
    var index: usize = 0;
    if (decimal.sign) {
        buffer[0] = '-';
        index = 1;
    }
    const point = decimal.exponent + @as(i32, @intCast(count));
    if (decimal.exponent < 0 and point > 0) {
        // The usual case: digits before and after the point. `point` is at
        // most 15 (the value is below 1e15), so the moves stay inside the
        // buffer.
        const whole: usize = @intCast(point);
        buffer[index..][0..24].* = digits[start..][0..24].*;
        buffer[index + whole] = '.';
        buffer[index + whole + 1 ..][0..24].* = digits[start + whole ..][0..24].*;
        return index + count + 1;
    }
    const significant = digits[start..24];
    if (decimal.exponent >= 0) {
        @memcpy(buffer[index..][0..significant.len], significant);
        index += significant.len;
        const zeros: usize = @intCast(decimal.exponent);
        @memset(buffer[index..][0..zeros], '0');
        return index + zeros;
    }
    const zeros: usize = @intCast(-point);
    @memcpy(buffer[index..][0..2], "0.");
    index += 2;
    @memset(buffer[index..][0..zeros], '0');
    index += zeros;
    @memcpy(buffer[index..][0..significant.len], significant);
    return index + significant.len;
}

const pairs: *const [200]u8 = block: {
    var table: [200]u8 = undefined;
    for (0..100) |value| {
        table[value * 2] = '0' + value / 10;
        table[value * 2 + 1] = '0' + value % 10;
    }
    const result = table;
    break :block &result;
};

/// Writes the decimal digits of `value` right-aligned ending before `end`;
/// returns where they start.
inline fn digitsBefore(digits: []u8, end: usize, value: u64) usize {
    var at = end;
    var rest = value;
    while (rest >= 100) {
        at -= 2;
        digits[at..][0..2].* = pairs[@intCast((rest % 100) * 2)..][0..2].*;
        rest /= 100;
    }
    if (rest >= 10) {
        at -= 2;
        digits[at..][0..2].* = pairs[@intCast(rest * 2)..][0..2].*;
    } else {
        at -= 1;
        digits[at] = '0' + @as(u8, @intCast(rest));
    }
    return at;
}

fn formatScaled(buffer: *[small_length]u8, scaled: f64, comptime decimals: usize) usize {
    // Digits are written right-aligned ending at 32, then copied with a
    // fixed-size move (the buffer always has room for 32 bytes).
    var digits: [64]u8 = undefined;
    var magnitude: u64 = @intFromFloat(@abs(scaled));
    var at: usize = 32;
    if (decimals > 0) {
        const divisor: u64 = comptime std.math.pow(u64, 10, decimals);
        var fraction = magnitude % divisor;
        magnitude /= divisor;
        comptime var remaining = decimals;
        inline while (remaining >= 2) : (remaining -= 2) {
            at -= 2;
            digits[at..][0..2].* = pairs[@intCast((fraction % 100) * 2)..][0..2].*;
            fraction /= 100;
        }
        if (remaining == 1) {
            at -= 1;
            digits[at] = '0' + @as(u8, @intCast(fraction));
        }
        at -= 1;
        digits[at] = '.';
    }
    at = digitsBefore(&digits, at, magnitude);
    if (scaled < 0) {
        at -= 1;
        digits[at] = '-';
    }
    buffer[0..32].* = digits[at..][0..32].*;
    return 32 - at;
}

fn formatInteger(buffer: *[20]u8, value: u64) usize {
    var digits: [20]u8 = undefined;
    var at: usize = digits.len;
    var rest = value;
    while (true) {
        at -= 1;
        digits[at] = '0' + @as(u8, @intCast(rest % 10));
        rest /= 10;
        if (rest == 0) break;
    }
    const length = digits.len - at;
    @memcpy(buffer[0..length], digits[at..]);
    return length;
}

const LayoutPiece = struct { text: []const u8 = "", index: usize = 0, negate: bool = false };

fn parseLayout(comptime layout: []const u8) []const LayoutPiece {
    comptime {
        var pieces: []const LayoutPiece = &.{};
        var rest = layout;
        while (std.mem.indexOfScalar(u8, rest, '{')) |open| {
            if (open > 0) pieces = pieces ++ [_]LayoutPiece{.{ .text = rest[0..open] }};
            const close = std.mem.indexOfScalarPos(u8, rest, open, '}').?;
            const inner = rest[open + 1 .. close];
            const negate = inner[0] == '-';
            const digit = if (negate) inner[1..] else inner;
            pieces = pieces ++ [_]LayoutPiece{.{ .index = digit[0] - '0', .negate = negate }};
            rest = rest[close + 1 ..];
        }
        if (rest.len > 0) pieces = pieces ++ [_]LayoutPiece{.{ .text = rest }};
        return pieces;
    }
}

/// A number formatted once as `{d}` would, for writing it and its negation
/// (`{d}` of `-value` is the same digits with the sign flipped).
pub const Signed = struct {
    /// A '-' followed by the digits of the magnitude.
    text: [small_length + 1]u8,
    length: usize,
    negative: bool,

    /// Null for a magnitude `formatSmall` does not take (other than 0).
    pub fn init(value: f64) ?Signed {
        var result: Signed = .{ .text = undefined, .length = 1, .negative = std.math.signbit(value) };
        result.text[0] = '-';
        const magnitude = @abs(value);
        if (magnitude == 0) {
            result.text[1] = '0';
        } else if (magnitude >= 1e-6 and magnitude < 1e15) {
            result.length = formatSmall(result.text[1..][0..small_length], magnitude);
        } else return null;
        return result;
    }

    /// Bytes `copy` may write (its text and spare bytes after it). It moves
    /// them from index 0 or 1 of `text`; the longest text (sign, "0.", 5
    /// zeros and 17 digits) fits in them.
    pub const copy_length = 32;
    comptime {
        std.debug.assert(copy_length + 1 <= small_length + 1 and 1 + 2 + 5 + 17 <= copy_length);
    }

    /// Writes the number (`negate`: its negation) with a fixed-size move;
    /// returns its length.
    pub fn copy(self: *const Signed, out: *[copy_length]u8, negate: bool) usize {
        const minus = self.negative != negate;
        const start: usize = if (minus) 0 else 1;
        out.* = self.text[start..][0..copy_length].*;
        return self.length + 1 - start;
    }

    pub fn pos(self: *const Signed) []const u8 {
        return if (self.negative) self.text[0 .. self.length + 1] else self.text[1 .. self.length + 1];
    }

    pub fn neg(self: *const Signed) []const u8 {
        return if (self.negative) self.text[1 .. self.length + 1] else self.text[0 .. self.length + 1];
    }
};

/// Appends PDF content text to a byte list without the formatting machinery
/// of `std.Io.Writer`: `print` takes `{}` placeholders for f64 numbers
/// (written as `{d}` would), strings and integers.
pub const Emitter = struct {
    list: *std.ArrayList(u8),
    allocator: std.mem.Allocator,

    pub fn raw(self: Emitter, bytes: []const u8) !void {
        try self.list.appendSlice(self.allocator, bytes);
    }

    /// Writes `layout`: text in which `{N}` stands for `values[N]` and
    /// `{-N}` for its negation (N a single digit), with one capacity check
    /// and fixed-size moves.
    pub fn signed(self: Emitter, comptime layout: []const u8, values: []const Signed) !void {
        const pieces = comptime parseLayout(layout);
        comptime var bound: usize = 0;
        inline for (pieces) |piece| bound += if (piece.text.len > 0) piece.text.len else Signed.copy_length;
        try self.list.ensureUnusedCapacity(self.allocator, bound);
        const out = self.list.unusedCapacitySlice()[0..bound];
        var used: usize = 0;
        inline for (pieces) |piece| {
            if (piece.text.len > 0) {
                out[used..][0..piece.text.len].* = piece.text[0..piece.text.len].*;
                used += piece.text.len;
            } else {
                used += values[piece.index].copy(out[used..][0..Signed.copy_length], piece.negate);
            }
        }
        self.list.items.len += used;
    }

    pub fn number(self: Emitter, value: f64) !void {
        try self.list.ensureUnusedCapacity(self.allocator, max_length);
        const unused = self.list.unusedCapacitySlice();
        self.list.items.len += format(unused[0..max_length], value);
    }

    pub fn integer(self: Emitter, value: u64) !void {
        var digits: [20]u8 = undefined;
        try self.raw(digits[0..formatInteger(&digits, value)]);
    }

    pub fn print(self: Emitter, comptime text: []const u8, args: anytype) !void {
        const info = @typeInfo(@TypeOf(args)).@"struct";
        // One capacity check for the whole line when only numbers and
        // integers are written.
        comptime var bounded = true;
        inline for (info.field_types) |field_type| switch (@typeInfo(field_type)) {
            .float, .comptime_float, .int, .comptime_int => {},
            else => bounded = false,
        };
        if (bounded) {
            try self.list.ensureUnusedCapacity(self.allocator, text.len + info.field_types.len * max_length);
            const out = self.list.unusedCapacitySlice();
            var used: usize = 0;
            comptime var pending: []const u8 = text;
            inline for (info.field_names, info.field_types) |name, field_type| {
                const at = comptime std.mem.indexOf(u8, pending, "{}") orelse @compileError("too many arguments");
                @memcpy(out[used..][0..at], pending[0..at]);
                used += at;
                const value = @field(args, name);
                switch (@typeInfo(field_type)) {
                    .float, .comptime_float => used += format(out[used..][0..max_length], value),
                    else => used += formatInteger(out[used..][0..20], value),
                }
                pending = pending[at + 2 ..];
            }
            comptime if (std.mem.indexOf(u8, pending, "{}") != null) @compileError("too few arguments");
            @memcpy(out[used..][0..pending.len], pending);
            self.list.items.len += used + pending.len;
            return;
        }
        comptime var rest: []const u8 = text;
        inline for (info.field_names, info.field_types) |name, field_type| {
            const at = comptime std.mem.indexOf(u8, rest, "{}") orelse @compileError("too many arguments");
            if (at > 0) try self.raw(rest[0..at]);
            const value = @field(args, name);
            switch (@typeInfo(field_type)) {
                .float, .comptime_float => try self.number(value),
                .int, .comptime_int => try self.integer(value),
                else => try self.raw(value),
            }
            rest = rest[at + 2 ..];
        }
        comptime if (std.mem.indexOf(u8, rest, "{}") != null) @compileError("too few arguments");
        if (rest.len > 0) try self.raw(rest);
    }
};

/// `{f}` wrapper: `writer.print("{f} w", .{number(width)})`.
pub const Number = struct {
    value: f64,
    pub fn format(self: Number, writer: *std.Io.Writer) std.Io.Writer.Error!void {
        return write(writer, self.value);
    }
};

pub fn number(value: f64) Number {
    return .{ .value = value };
}

fn expectSame(value: f64) !void {
    var fast_buffer: [1024]u8 = undefined;
    var std_buffer: [1024]u8 = undefined;
    var fast = std.Io.Writer.fixed(&fast_buffer);
    var reference = std.Io.Writer.fixed(&std_buffer);
    try write(&fast, value);
    try reference.print("{d}", .{value});
    std.testing.expectEqualStrings(reference.buffered(), fast.buffered()) catch |failure| {
        std.debug.print("value {e}\n", .{value});
        return failure;
    };
}

test "a signed number writes as {d} writes the value and its negation" {
    for ([_]f64{ 0, -0.0, 1, -2.5, 4.41827799864635, -2.761423749153968, 1e-6, -0.0000012345678901234567, 999999999999999.9, 123456.789 }) |value| {
        const signed = Signed.init(value).?;
        var buffer: [1024]u8 = undefined;
        try std.testing.expectEqualStrings(try std.fmt.bufPrint(&buffer, "{d}", .{value}), signed.pos());
        try std.testing.expectEqualStrings(try std.fmt.bufPrint(&buffer, "{d}", .{-value}), signed.neg());
    }
    try std.testing.expect(Signed.init(1e15) == null);
    try std.testing.expect(Signed.init(-9e-7) == null);
}

test "fast number formatting matches {d}" {
    const fixed = [_]f64{ 0, -0.0, 1, -1, 0.5, 0.4, 0.1, 0.2, 0.3, 0.37, 150, 100, 1e-7, 1e-10, 123456.789, -0.000001, 1e14, 1e15, 1e16, 1e21, 0.1 + 0.2, 595.28, 841.89, 0.5522847498307936, 2.5e-5, 999999999.999999999, std.math.pi, 1.0 / 3.0, 4503599627370497, 7.000000000000001 };
    for (fixed) |value| try expectSame(value);
    var random = std.Random.DefaultPrng.init(42);
    const r = random.random();
    for (0..400_000) |index| {
        const value = switch (index % 5) {
            0 => r.float(f64) * 1000 - 500,
            1 => @as(f64, @floatFromInt(r.intRangeAtMost(i64, -100000, 100000))) / 100,
            2 => @as(f64, @floatFromInt(r.intRangeAtMost(i64, -1000000, 1000000))) / 1000 * 0.37,
            3 => if (index % 2 == 0) @as(f64, @floatFromInt(r.int(u16))) / 255 else @as(f64, @floatFromInt(r.intRangeAtMost(i64, -999_999_999_999_999, 999_999_999_999_999))) / ([_]f64{ 1, 10, 100, 1000, 10000, 100000 })[r.uintLessThan(usize, 6)],
            else => @as(f64, @bitCast(r.int(u64))),
        };
        if (std.math.isFinite(value)) try expectSame(value);
    }
}
