//! Fast `{d}` formatting for f64 values in content streams. Numbers with up
//! to 9 decimals whose shortest decimal form is found by scaling are written
//! directly; everything else falls back to std's shortest round-trip
//! formatting, so the output is byte-identical to `{d}`.
const std = @import("std");

const powers = [_]f64{ 1, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9 };
const limit: f64 = 9007199254740992; // 2^53

pub fn write(writer: *std.Io.Writer, value: f64) std.Io.Writer.Error!void {
    if (value == 0 and !std.math.signbit(value)) return writer.writeByte('0');
    if (!(@abs(value) < 1e15) or value == 0) return writer.print("{d}", .{value});
    inline for (powers, 0..) |power, decimals| {
        const scaled = @round(value * power);
        if (@abs(scaled) < limit and scaled / power == value) return writeScaled(writer, scaled, decimals);
    }
    return writer.print("{d}", .{value});
}

fn writeScaled(writer: *std.Io.Writer, scaled: f64, comptime decimals: usize) std.Io.Writer.Error!void {
    var digits: [24]u8 = undefined;
    var magnitude: u64 = @intFromFloat(@abs(scaled));
    var at: usize = digits.len;
    var count: usize = 0;
    while (true) {
        if (decimals > 0 and count == decimals) {
            at -= 1;
            digits[at] = '.';
        }
        at -= 1;
        digits[at] = '0' + @as(u8, @intCast(magnitude % 10));
        magnitude /= 10;
        count += 1;
        if (magnitude == 0 and count > decimals) break;
    }
    if (scaled < 0) {
        at -= 1;
        digits[at] = '-';
    }
    try writer.writeAll(digits[at..]);
}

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

test "fast number formatting matches {d}" {
    const fixed = [_]f64{ 0, -0.0, 1, -1, 0.5, 0.4, 0.1, 0.2, 0.3, 0.37, 150, 100, 1e-7, 1e-10, 123456.789, -0.000001, 1e14, 1e15, 1e16, 1e21, 0.1 + 0.2, 595.28, 841.89, 0.5522847498307936, 2.5e-5, 999999999.999999999, std.math.pi, 1.0 / 3.0, 4503599627370497, 7.000000000000001 };
    for (fixed) |value| try expectSame(value);
    var random = std.Random.DefaultPrng.init(42);
    const r = random.random();
    for (0..200_000) |index| {
        const value = switch (index % 5) {
            0 => r.float(f64) * 1000 - 500,
            1 => @as(f64, @floatFromInt(r.intRangeAtMost(i64, -100000, 100000))) / 100,
            2 => @as(f64, @floatFromInt(r.intRangeAtMost(i64, -1000000, 1000000))) / 1000 * 0.37,
            3 => @as(f64, @floatFromInt(r.int(u16))) / 255,
            else => @as(f64, @bitCast(r.int(u64))),
        };
        if (std.math.isFinite(value)) try expectSame(value);
    }
}
