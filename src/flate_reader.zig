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
