const std = @import("std");
const Allocator = std.mem.Allocator;

pub const HexBlock = struct { data: []u8, first_digit: i32, eof: bool };

pub fn hexBlock(allocator: Allocator, bytes: []const u8, initial: i32) !HexBlock {
    if (initial < -1 or initial > 15) return error.InvalidHexDigitState;
    var output: std.ArrayList(u8) = .empty;
    errdefer output.deinit(allocator);
    var first = initial;
    var eof = false;
    for (bytes) |byte| {
        if (byte == '>') {
            eof = true;
            break;
        }
        const digit = std.fmt.charToDigit(byte, 16) catch continue;
        if (first < 0) first = digit else {
            try output.append(allocator, @intCast(first * 16 + digit));
            first = -1;
        }
    }
    if (eof and first >= 0) {
        try output.append(allocator, @intCast(first * 16));
        first = -1;
    }
    return .{ .data = try output.toOwnedSlice(allocator), .first_digit = first, .eof = eof };
}

pub fn ascii85Group(allocator: Allocator, input: []const u8) ![]u8 {
    if (input.len != 5) return error.InvalidAscii85Group;
    var number: i64 = 0;
    for (input) |byte| number = number * 85 + @as(i64, byte) - 33;
    const output = try allocator.alloc(u8, 4);
    std.mem.writeInt(u32, output[0..4], @truncate(@as(u64, @bitCast(number))), .big);
    return output;
}

pub fn runLengthBlock(allocator: Allocator, header: []const u8, literal: []const u8) ![]u8 {
    if (header.len != 2 or header[0] == 128) return error.InvalidRunLengthHeader;
    if (header[0] < 128) {
        const length = @min(literal.len, header[0]);
        const output = try allocator.alloc(u8, length + 1);
        output[0] = header[1];
        @memcpy(output[1..], literal[0..length]);
        return output;
    }
    const output = try allocator.alloc(u8, 257 - @as(usize, header[0]));
    @memset(output, header[1]);
    return output;
}

test "public reader block kernels retain state and release every failed allocation" {
    var backing = std.testing.FailingAllocator.init(std.testing.allocator, .{ .resize_fail_index = 0 });
    try std.testing.checkAllAllocationFailures(backing.allocator(), exerciseBlocks, .{});
    try std.testing.expectError(error.InvalidHexDigitState, hexBlock(std.testing.allocator, "", 16));
    try std.testing.expectError(error.InvalidAscii85Group, ascii85Group(std.testing.allocator, "four"));
    try std.testing.expectError(error.InvalidRunLengthHeader, runLengthBlock(std.testing.allocator, &.{128}, ""));
}

fn exerciseBlocks(allocator: Allocator) !void {
    const first = try hexBlock(allocator, "AzB C", -1);
    defer allocator.free(first.data);
    try std.testing.expectEqualSlices(u8, &.{0xab}, first.data);
    try std.testing.expectEqual(@as(i32, 12), first.first_digit);
    const last = try hexBlock(allocator, "> ignored", first.first_digit);
    defer allocator.free(last.data);
    try std.testing.expectEqualSlices(u8, &.{0xc0}, last.data);
    try std.testing.expect(last.eof);
    const group = try ascii85Group(allocator, "87cUR");
    defer allocator.free(group);
    try std.testing.expectEqualStrings("Hell", group);
    const literal = try runLengthBlock(allocator, &.{ 2, 'A' }, "B");
    defer allocator.free(literal);
    try std.testing.expectEqualStrings("AB", literal);
    const repeated = try runLengthBlock(allocator, &.{ 254, 'Z' }, "");
    defer allocator.free(repeated);
    try std.testing.expectEqualStrings("ZZZ", repeated);
}
