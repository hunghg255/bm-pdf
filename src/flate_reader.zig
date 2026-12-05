const std = @import("std");
const Allocator = std.mem.Allocator;

pub const Table = struct { codes: []i32, max_length: u4 };

pub fn huffman(allocator: Allocator, lengths: []const u8) !Table {
    if (lengths.len > 65536) return error.InvalidFlateCodeLengths;
    var maximum: u8 = 0;
    for (lengths) |length| maximum = @max(maximum, length);
    if (maximum > 15) return error.InvalidFlateCodeLengths;
    const codes = try allocator.alloc(i32, @as(usize, 1) << @as(u4, @intCast(maximum)));
    @memset(codes, 0);
    var canonical: u32 = 0;
    for (1..@as(usize, maximum) + 1) |width| {
        for (lengths, 0..) |length, symbol| {
            if (length != width) continue;
            var reversed: usize = 0;
            var remaining = canonical;
            for (0..width) |_| {
                reversed = reversed * 2 + (remaining & 1);
                remaining >>= 1;
            }
            var slot = reversed;
            while (slot < codes.len) : (slot += @as(usize, 1) << @as(u4, @intCast(width))) codes[slot] = @intCast((width << 16) | symbol);
            canonical += 1;
        }
        canonical *= 2;
    }
    return .{ .codes = codes, .max_length = @intCast(maximum) };
}

pub fn copyMatch(buffer: []u8, position: usize, distance: usize, length: usize) !void {
    if (position > buffer.len or length > buffer.len - position) return error.InvalidFlateMatchBounds;
    for (position..position + length) |offset| buffer[offset] = if (offset >= distance) buffer[offset - distance] else 0;
}

/// Returns the `length` bytes of an LZ77 match given only the bytes that
/// precede it (`window`, at most `distance` bytes). Positions before the start
/// of the output read as zero, like `copyMatch`. Unlike `copyMatch`, no caller
/// buffer is modified, which keeps WebAssembly calls cheap and copy-safe.
pub fn expandMatch(allocator: std.mem.Allocator, window: []const u8, distance: usize, length: usize) ![]u8 {
    if (window.len > distance or distance == 0 and length > 0) return error.InvalidFlateMatchBounds;
    const output = try allocator.alloc(u8, length);
    for (output, 0..) |*byte, index| {
        if (index >= distance) {
            byte.* = output[index - distance];
        } else {
            const back = distance - index;
            byte.* = if (back <= window.len) window[window.len - back] else 0;
        }
    }
    return output;
}

test "match expansion from a window agrees with in-place copies" {
    var buffer = [_]u8{ 'A', 'B', 'C', 0, 0, 0, 0, 0, 0, 0 };
    for ([_]usize{ 1, 2, 3, 4, 9 }) |distance| {
        var copy = buffer;
        try copyMatch(&copy, 3, distance, 7);
        const window = buffer[3 - @min(3, distance) .. 3];
        const expanded = try expandMatch(std.testing.allocator, window, distance, 7);
        defer std.testing.allocator.free(expanded);
        try std.testing.expectEqualSlices(u8, copy[3..], expanded);
    }
    try std.testing.expectError(error.InvalidFlateMatchBounds, expandMatch(std.testing.allocator, "abc", 2, 1));
    try std.testing.expectError(error.OutOfMemory, expandMatch(std.testing.failing_allocator, "", 1, 1));
}

test "flate reader tables release failed allocations and match expansion stays bounded" {
    var backing = std.testing.FailingAllocator.init(std.testing.allocator, .{ .resize_fail_index = 0 });
    try std.testing.checkAllAllocationFailures(backing.allocator(), exerciseTable, .{});
    try std.testing.expectError(error.InvalidFlateCodeLengths, huffman(std.testing.allocator, &.{16}));
    var buffer = [_]u8{ 'A', 'B', 0, 0, 0, 0, 0, 0 };
    try copyMatch(&buffer, 2, 2, 6);
    try std.testing.expectEqualStrings("ABABABAB", &buffer);
    try copyMatch(&buffer, 0, 9, 3);
    try std.testing.expectEqualSlices(u8, &.{ 0, 0, 0 }, buffer[0..3]);
    try std.testing.expectError(error.InvalidFlateMatchBounds, copyMatch(&buffer, 7, 1, 2));
}

fn exerciseTable(allocator: Allocator) !void {
    const table = try huffman(allocator, &.{ 2, 2, 2, 2 });
    defer allocator.free(table.codes);
    try std.testing.expectEqual(@as(u4, 2), table.max_length);
    try std.testing.expectEqualSlices(i32, &.{ 0x20000, 0x20002, 0x20001, 0x20003 }, table.codes);
}
