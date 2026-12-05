const std = @import("std");

pub fn format(allocator: std.mem.Allocator, parts: []const []const u16, dictionary: bool) ![]u16 {
    if (dictionary and parts.len % 2 != 0) return error.InvalidDictionaryEntryCount;
    var result: std.ArrayList(u16) = .empty;
    errdefer result.deinit(allocator);
    try result.appendSlice(allocator, if (dictionary) &.{ 60, 60, 10 } else &.{ 91, 32 });
    for (parts, 0..) |part, index| {
        try result.appendSlice(allocator, part);
        try result.append(allocator, if (dictionary and index % 2 == 1) 10 else 32);
    }
    try result.appendSlice(allocator, if (dictionary) &.{ 62, 62 } else &.{93});
    return result.toOwnedSlice(allocator);
}

fn exerciseFormat(allocator: std.mem.Allocator) !void {
    const parts = [_][]const u16{ &.{ 47, 65 }, &.{ 40, 0xd800, 0x3a9, 41 } };
    const array = try format(allocator, &parts, false);
    defer allocator.free(array);
    try std.testing.expectEqualSlices(u16, &.{ 91, 32, 47, 65, 32, 40, 0xd800, 0x3a9, 41, 32, 93 }, array);
    const dictionary = try format(allocator, &parts, true);
    defer allocator.free(dictionary);
    try std.testing.expectEqualSlices(u16, &.{ 60, 60, 10, 47, 65, 32, 40, 0xd800, 0x3a9, 41, 10, 62, 62 }, dictionary);
    try std.testing.expectError(error.InvalidDictionaryEntryCount, format(allocator, parts[0..1], true));
    const empty = try format(allocator, &.{}, true);
    defer allocator.free(empty);
    try std.testing.expectEqualSlices(u16, &.{ 60, 60, 10, 62, 62 }, empty);
}

test "container formatting preserves raw UTF16 and releases every failed allocation" {
    var backing = std.testing.FailingAllocator.init(std.testing.allocator, .{ .resize_fail_index = 0 });
    try std.testing.checkAllAllocationFailures(backing.allocator(), exerciseFormat, .{});
}
