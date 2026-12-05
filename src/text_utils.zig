const std = @import("std");

pub fn clean(allocator: std.mem.Allocator, units: []const u16) ![]u16 {
    var result: std.ArrayList(u16) = .empty;
    errdefer result.deinit(allocator);
    for (units) |unit| switch (unit) {
        9, 0x85, 0x2028, 0x2029 => try result.appendSlice(allocator, &.{ 32, 32, 32, 32 }),
        8, 11 => {},
        else => try result.append(allocator, unit),
    };
    return result.toOwnedSlice(allocator);
}

fn exerciseClean(allocator: std.mem.Allocator) !void {
    const units = [_]u16{ 65, 9, 8, 11, 0x85, 0x2028, 0x2029, 10, 13, 12, 0xd800, 0xdc00, 0xdfff, 0, 0xffff };
    const result = try clean(allocator, &units);
    defer allocator.free(result);
    try std.testing.expectEqualSlices(u16, &.{ 65, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 10, 13, 12, 0xd800, 0xdc00, 0xdfff, 0, 0xffff }, result);
    const empty = try clean(allocator, &.{});
    defer allocator.free(empty);
    try std.testing.expectEqual(@as(usize, 0), empty.len);
}

test "UTF16 cleanup preserves surrogate units and releases all failed allocations" {
    var backing = std.testing.FailingAllocator.init(std.testing.allocator, .{ .resize_fail_index = 0 });
    try std.testing.checkAllAllocationFailures(backing.allocator(), exerciseClean, .{});
}
