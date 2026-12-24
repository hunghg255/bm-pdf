//! Unaligned little-endian loads and stores for hot loops. In ReleaseSmall
//! (the WebAssembly build) `std.mem.readInt` and `writeInt` copy their bytes
//! one at a time; these are one load or store instruction in every build.
const std = @import("std");

pub inline fn load(comptime T: type, source: *const [@sizeOf(T)]u8) T {
    return std.mem.littleToNative(T, @as(*align(1) const T, @ptrCast(source)).*);
}

pub inline fn store(comptime T: type, target: *[@sizeOf(T)]u8, value: T) void {
    @as(*align(1) T, @ptrCast(target)).* = std.mem.nativeToLittle(T, value);
}

test "unaligned loads and stores are little-endian" {
    const bytes = [_]u8{ 0, 1, 2, 3, 4, 5, 6, 7, 8 };
    try std.testing.expectEqual(@as(u16, 0x0201), load(u16, bytes[1..3]));
    try std.testing.expectEqual(@as(u32, 0x04030201), load(u32, bytes[1..5]));
    try std.testing.expectEqual(@as(u64, 0x0807060504030201), load(u64, bytes[1..9]));
    var target: [9]u8 = @splat(0xff);
    store(u32, target[1..5], 0x04030201);
    try std.testing.expectEqualSlices(u8, &.{ 0xff, 1, 2, 3, 4, 0xff, 0xff, 0xff, 0xff }, &target);
    store(u64, target[1..9], 0x0807060504030201);
    try std.testing.expectEqualSlices(u8, &.{ 0xff, 1, 2, 3, 4, 5, 6, 7, 8 }, &target);
}
