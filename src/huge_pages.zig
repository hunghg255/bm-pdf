//! Large private buffers backed by transparent huge pages where available.
//!
//! Copying a big input (tens of MB) into fresh memory costs more in page
//! faults than in the copy itself: one fault per 4 KiB page. A 2 MiB-aligned
//! mapping advised as MADV_HUGEPAGE takes one fault per 2 MiB instead.
const std = @import("std");
const builtin = @import("builtin");

const huge_page = 2 * 1024 * 1024;
/// Below this, the general-purpose allocator is as fast.
pub const threshold = 4 * 1024 * 1024;
const supported = builtin.os.tag == .linux and !builtin.cpu.arch.isWasm();

pub const Buffer = struct {
    /// The usable bytes.
    bytes: []u8,
    /// The whole mapping, to unmap.
    mapping: []align(std.heap.page_size_min) u8,

    pub fn deinit(self: Buffer) void {
        if (supported) std.posix.munmap(self.mapping);
    }
};

/// A buffer of `length` bytes, or null where huge pages are not available
/// (callers then use their allocator).
pub fn alloc(length: usize) ?Buffer {
    if (!supported or length < threshold) return null;
    const total = std.math.add(usize, length, huge_page) catch return null;
    const mapping = std.posix.mmap(null, total, .{ .READ = true, .WRITE = true }, .{ .TYPE = .PRIVATE, .ANONYMOUS = true }, -1, 0) catch return null;
    const start = std.mem.alignForward(usize, @intFromPtr(mapping.ptr), huge_page);
    const aligned: [*]align(std.heap.page_size_min) u8 = @ptrFromInt(start);
    const usable = std.mem.alignForward(usize, length, huge_page);
    if (start + usable > @intFromPtr(mapping.ptr) + total) {
        std.posix.madvise(mapping.ptr, total, std.posix.MADV.HUGEPAGE) catch {};
    } else std.posix.madvise(aligned, usable, std.posix.MADV.HUGEPAGE) catch {};
    return .{ .bytes = aligned[0..length], .mapping = mapping };
}

test "huge buffers are writable and released" {
    const buffer = alloc(threshold + 123) orelse return;
    defer buffer.deinit();
    @memset(buffer.bytes, 7);
    try std.testing.expectEqual(@as(u8, 7), buffer.bytes[buffer.bytes.len - 1]);
}
