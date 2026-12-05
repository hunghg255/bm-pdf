const std = @import("std");
const Allocator = std.mem.Allocator;

pub fn encode(allocator: Allocator, rows: []const []const i32, sizes: []const []const u32, widths: []const u32) ![]u8 {
    if (widths.len != 3 or rows.len != sizes.len) return error.InvalidXrefStreamShape;
    var stride: usize = 0;
    for (widths) |width| {
        if (width > 1024) return error.InvalidXrefStreamWidth;
        stride += width;
    }
    for (rows, sizes) |row, size| {
        if (row.len != 3 or size.len != 3) return error.InvalidXrefStreamShape;
        for (size) |width| if (width > 1024) return error.InvalidXrefStreamWidth;
    }
    const total = std.math.mul(usize, stride, rows.len) catch return error.XrefStreamTooLarge;
    const output = try allocator.alloc(u8, total);
    var offset: usize = 0;
    for (rows, sizes) |row, size| {
        for (widths, 0..) |width, field| {
            var remaining = width;
            while (remaining > 0) {
                remaining -= 1;
                output[offset] = if (remaining < size[field]) @truncate(@as(u32, @bitCast(row[field])) >> @as(u5, @intCast((remaining % 4) * 8))) else 0;
                offset += 1;
            }
        }
    }
    return output;
}

test "xref stream packing retains source 32-bit shifts and releases failed allocations" {
    var backing = std.testing.FailingAllocator.init(std.testing.allocator, .{ .resize_fail_index = 0 });
    try std.testing.checkAllAllocationFailures(backing.allocator(), exercisePacking, .{});
    try std.testing.expectError(error.InvalidXrefStreamShape, encode(std.testing.allocator, &.{}, &.{}, &.{ 1, 2 }));
    try std.testing.expectError(error.InvalidXrefStreamWidth, encode(std.testing.allocator, &.{}, &.{}, &.{ 1, 2048, 2 }));
}

fn exercisePacking(allocator: Allocator) !void {
    const rows = [_][]const i32{ &.{ 2, 0x12345678, 3 }, &.{ 0, -1, 65535 } };
    const sizes = [_][]const u32{ &.{ 1, 6, 1 }, &.{ 1, 1, 2 } };
    const encoded = try encode(allocator, &rows, &sizes, &.{ 1, 6, 2 });
    defer allocator.free(encoded);
    try std.testing.expectEqualSlices(u8, &.{ 2, 0x56, 0x78, 0x12, 0x34, 0x56, 0x78, 0, 3, 0, 0, 0, 0, 0, 0, 255, 255, 255 }, encoded);
}
