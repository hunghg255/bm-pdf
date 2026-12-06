//! The allocator for saved PDFs, which JS owns until it collects them.
//!
//! Large ones live in huge-page mappings (huge_pages.zig). Smaller ones take
//! at least a warm-pool block (warm_pool.zig), whose pages are already
//! faulted in: a program saving one small document after another would
//! otherwise fault in fresh heap pages for every file, since each saved
//! buffer stays allocated until the garbage collector releases it. A file
//! under 64 KiB thus holds 64 KiB.
const std = @import("std");
const builtin = @import("builtin");

const inner = @import("huge_pages.zig").allocator;
const min_block = @import("warm_pool.zig").min_block;
const supported = builtin.os.tag == .linux and !builtin.cpu.arch.isWasm();

pub const allocator: std.mem.Allocator = if (supported) .{ .ptr = undefined, .vtable = &.{
    .alloc = SavedBlocks.alloc,
    .resize = SavedBlocks.resize,
    .remap = SavedBlocks.remap,
    .free = SavedBlocks.free,
} } else inner;

const SavedBlocks = struct {
    /// Every non-empty block is at least `min_block` bytes underneath.
    fn rounded(length: usize) usize {
        return if (length == 0) 0 else @max(length, min_block);
    }

    fn alloc(_: *anyopaque, length: usize, alignment: std.mem.Alignment, return_address: usize) ?[*]u8 {
        return inner.rawAlloc(rounded(length), alignment, return_address);
    }

    fn resize(_: *anyopaque, memory: []u8, alignment: std.mem.Alignment, new_length: usize, return_address: usize) bool {
        if (new_length == 0) return false;
        if (rounded(memory.len) == rounded(new_length)) return true;
        return inner.rawResize(memory.ptr[0..rounded(memory.len)], alignment, rounded(new_length), return_address);
    }

    fn remap(_: *anyopaque, memory: []u8, alignment: std.mem.Alignment, new_length: usize, return_address: usize) ?[*]u8 {
        if (new_length == 0) return null;
        if (rounded(memory.len) == rounded(new_length)) return memory.ptr;
        return inner.rawRemap(memory.ptr[0..rounded(memory.len)], alignment, rounded(new_length), return_address);
    }

    fn free(_: *anyopaque, memory: []u8, alignment: std.mem.Alignment, return_address: usize) void {
        if (memory.len != 0) inner.rawFree(memory.ptr[0..rounded(memory.len)], alignment, return_address);
    }
};

test "saved blocks keep their rounded size through growth and shrinking" {
    const a = allocator;
    var list: std.ArrayList(u8) = .empty;
    defer list.deinit(a);
    for (0..300 * 1024) |index| try list.append(a, @truncate(index));
    for (list.items, 0..) |byte, index| try std.testing.expectEqual(@as(u8, @truncate(index)), byte);
    list.shrinkAndFree(a, 100);
    const owned = try list.toOwnedSlice(a);
    defer a.free(owned);
    try std.testing.expectEqual(@as(usize, 100), owned.len);
    for (owned, 0..) |byte, index| try std.testing.expectEqual(@as(u8, @truncate(index)), byte);
    const small = try a.alloc(u8, 10);
    @memset(small, 1);
    try std.testing.expect(a.resize(small, 1000));
    a.free(small.ptr[0..1000]);
}
