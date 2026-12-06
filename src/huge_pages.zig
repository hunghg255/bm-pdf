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
        if (supported) release(self.mapping);
    }
};

/// Freed mappings kept for reuse. Where huge pages are not granted, filling
/// fresh memory costs a fault per 4 KiB page (a 24 MB copy takes several
/// times longer than into memory already touched), so loading or saving one
/// large document after another reuses the previous mappings.
const Mapping = []align(std.heap.page_size_min) u8;
const cache_slots = 8;
const cache_limit = 256 * 1024 * 1024;
var cache: [cache_slots]?Mapping = @splat(null);
var cache_lock = std.atomic.Value(bool).init(false);

fn lockCache() void {
    while (cache_lock.cmpxchgWeak(false, true, .acquire, .monotonic) != null) std.atomic.spinLoopHint();
}

fn unlockCache() void {
    cache_lock.store(false, .release);
}

/// A mapping of at least `total` bytes: a cached one of up to twice that
/// size, else a new one.
fn obtain(total: usize) ?Mapping {
    lockCache();
    var best: ?usize = null;
    for (cache, 0..) |slot, index| if (slot) |mapping| {
        if (mapping.len < total or mapping.len / 2 > total) continue;
        if (best == null or mapping.len < cache[best.?].?.len) best = index;
    };
    if (best) |index| {
        const mapping = cache[index].?;
        cache[index] = null;
        unlockCache();
        return mapping;
    }
    unlockCache();
    return std.posix.mmap(null, total, .{ .READ = true, .WRITE = true }, .{ .TYPE = .PRIVATE, .ANONYMOUS = true }, -1, 0) catch null;
}

fn release(mapping: Mapping) void {
    if (mapping.len <= cache_limit) {
        lockCache();
        var cached: usize = 0;
        var free_slot: ?usize = null;
        var smallest: ?usize = null;
        for (cache, 0..) |slot, index| {
            if (slot) |held| {
                cached += held.len;
                if (smallest == null or held.len < cache[smallest.?].?.len) smallest = index;
            } else if (free_slot == null) free_slot = index;
        }
        // Keep the newest mapping, evicting the smallest one when full.
        var evicted: ?Mapping = null;
        if (free_slot == null and smallest != null and cache[smallest.?].?.len < mapping.len) {
            evicted = cache[smallest.?];
            cached -= evicted.?.len;
            cache[smallest.?] = null;
            free_slot = smallest;
        }
        if (free_slot != null and cached + mapping.len <= cache_limit) {
            cache[free_slot.?] = mapping;
            unlockCache();
            if (evicted) |old| std.posix.munmap(old);
            return;
        }
        if (evicted) |old| cache[free_slot.?] = old;
        unlockCache();
    }
    std.posix.munmap(mapping);
}

/// A buffer of `length` bytes, or null where huge pages are not available
/// (callers then use their allocator).
pub fn alloc(length: usize) ?Buffer {
    if (!supported or length < threshold) return null;
    const total = std.math.add(usize, length, huge_page) catch return null;
    const mapping = obtain(total) orelse return null;
    const start = std.mem.alignForward(usize, @intFromPtr(mapping.ptr), huge_page);
    const aligned: [*]align(std.heap.page_size_min) u8 = @ptrFromInt(start);
    const usable = std.mem.alignForward(usize, length, huge_page);
    if (start + usable > @intFromPtr(mapping.ptr) + mapping.len) {
        std.posix.madvise(mapping.ptr, mapping.len, std.posix.MADV.HUGEPAGE) catch {};
    } else std.posix.madvise(aligned, usable, std.posix.MADV.HUGEPAGE) catch {};
    return .{ .bytes = aligned[0..length], .mapping = mapping };
}

test "huge buffers are writable and released" {
    const buffer = alloc(threshold + 123) orelse return;
    defer buffer.deinit();
    @memset(buffer.bytes, 7);
    try std.testing.expectEqual(@as(u8, 7), buffer.bytes[buffer.bytes.len - 1]);
}

/// Blocks of at least this many bytes come from huge-page mappings in
/// `allocator`.
pub const large = 4 * 1024 * 1024;

/// The general-purpose C allocator, except that large blocks (saved PDFs)
/// are separate mappings backed by huge pages: filling them takes a few
/// faults instead of one per 4 KiB, and freeing returns them at once.
pub const allocator: std.mem.Allocator = if (supported) .{ .ptr = undefined, .vtable = &vtable } else backing;

const backing = if (builtin.link_libc) @import("warm_pool.zig").allocator else std.heap.smp_allocator;
const vtable: std.mem.Allocator.VTable = .{ .alloc = allocLarge, .resize = resizeLarge, .remap = remapLarge, .free = freeLarge };

/// Stored right before a large block.
const Header = struct { mapping: [*]align(std.heap.page_size_min) u8, total: usize, capacity: usize };

fn header(memory: [*]u8) *Header {
    return @ptrFromInt(@intFromPtr(memory) - @sizeOf(Header));
}

fn allocLarge(_: *anyopaque, length: usize, alignment: std.mem.Alignment, return_address: usize) ?[*]u8 {
    if (length < large or alignment.toByteUnits() > std.heap.page_size_min) return backing.rawAlloc(length, alignment, return_address);
    const rounded = std.mem.alignForward(usize, length, huge_page);
    const total = std.math.add(usize, rounded, huge_page + std.heap.page_size_min) catch return null;
    const mapping = obtain(total) orelse return null;
    const start = std.mem.alignForward(usize, @intFromPtr(mapping.ptr) + std.heap.page_size_min, huge_page);
    const capacity = @intFromPtr(mapping.ptr) + mapping.len - start;
    const block: [*]align(std.heap.page_size_min) u8 = @ptrFromInt(start);
    std.posix.madvise(block, std.mem.alignBackward(usize, capacity, huge_page), std.posix.MADV.HUGEPAGE) catch {};
    populate(block, 0, length);
    header(block).* = .{ .mapping = mapping.ptr, .total = mapping.len, .capacity = capacity };
    return block;
}

/// Faults in `block[from..to]` with one call: where huge pages are not
/// granted, a fresh megabyte otherwise costs 256 separate page faults as it
/// is first written. (Pages already present, as in a reused mapping, are
/// skipped; kernels without MADV_POPULATE_WRITE fault them lazily.)
fn populate(block: [*]align(std.heap.page_size_min) u8, from: usize, to: usize) void {
    const start = std.mem.alignBackward(usize, from, std.heap.page_size_min);
    const end = std.mem.alignForward(usize, to, std.heap.page_size_min);
    if (end <= start) return;
    const MADV_POPULATE_WRITE = 23;
    _ = std.os.linux.madvise(block + start, end - start, MADV_POPULATE_WRITE);
}

fn resizeLarge(_: *anyopaque, memory: []u8, alignment: std.mem.Alignment, new_length: usize, return_address: usize) bool {
    if (memory.len >= large and alignment.toByteUnits() <= std.heap.page_size_min) {
        if (new_length < large or new_length > header(memory.ptr).capacity) return false;
        if (new_length > memory.len) populate(@alignCast(memory.ptr), memory.len, new_length);
        return true;
    }
    if (new_length >= large) return false;
    return backing.rawResize(memory, alignment, new_length, return_address);
}

fn remapLarge(context: *anyopaque, memory: []u8, alignment: std.mem.Alignment, new_length: usize, return_address: usize) ?[*]u8 {
    if (memory.len >= large or new_length >= large) return if (resizeLarge(context, memory, alignment, new_length, return_address)) memory.ptr else null;
    return backing.rawRemap(memory, alignment, new_length, return_address);
}

fn freeLarge(_: *anyopaque, memory: []u8, alignment: std.mem.Alignment, return_address: usize) void {
    if (memory.len >= large and alignment.toByteUnits() <= std.heap.page_size_min) {
        const info = header(memory.ptr).*;
        release(info.mapping[0..info.total]);
    } else backing.rawFree(memory, alignment, return_address);
}

test "the large-block allocator grows, shrinks and frees across the threshold" {
    const a = allocator;
    var list: std.ArrayList(u8) = .empty;
    defer list.deinit(a);
    for (0..3 * large) |index| try list.append(a, @truncate(index));
    try std.testing.expectEqual(@as(u8, @truncate(3 * large - 1)), list.items[3 * large - 1]);
    const owned = try list.toOwnedSlice(a);
    defer a.free(owned);
    const small = try a.alloc(u8, 100);
    a.free(small);
    const exact = try a.alloc(u8, large);
    @memset(exact, 1);
    try std.testing.expect(!a.resize(exact, large - 1));
    try std.testing.expect(a.resize(exact, large + 4096));
    a.free(exact.ptr[0 .. large + 4096]);
}
