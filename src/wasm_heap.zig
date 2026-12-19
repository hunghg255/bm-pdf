//! The WebAssembly build's allocator: std.heap.BrkAllocator's design
//! (power-of-two size classes with free lists; 64 KiB "big pages" for
//! slabs and large allocations), except that linear memory grows in steps
//! of at least an eighth of its size (4 MiB at least) instead of by each
//! allocation's own size. Every memory.grow is expensive in a JS engine
//! (views over the old buffer are detached, and the engine counts the new
//! memory as external memory pressure, which brings collections forward),
//! and a document's work makes thousands of big-page requests.
//!
//! Single-threaded, like the WebAssembly build.
const std = @import("std");
const builtin = @import("builtin");
const Allocator = std.mem.Allocator;
const Alignment = std.mem.Alignment;
const math = std.math;

comptime {
    if (!builtin.single_threaded) @compileError("wasm_heap is single-threaded");
}

const wasm_page_size = 64 * 1024;
const bigpage_size = 64 * 1024;
const min_class = math.log2(math.ceilPowerOfTwoAssert(usize, 1 + @sizeOf(usize)));
const size_class_count = math.log2(bigpage_size) - min_class;
const big_size_class_count = math.log2(math.maxInt(usize) / bigpage_size) + 1;
const min_step = 4 * 1024 * 1024;

var next_addrs: [size_class_count]usize = @splat(0);
var frees: [size_class_count]usize = @splat(0);
var big_frees: [big_size_class_count]usize = @splat(0);
/// Grown memory not handed out yet: [reserve_start, reserve_end).
var reserve_start: usize = 0;
var reserve_end: usize = 0;
/// Bytes handed out and not freed (whole slots and big pages): unlike the
/// memory's size, which only grows, this falls again when work is freed.
var live: usize = 0;

pub fn liveBytes() usize {
    return live;
}

pub const allocator: Allocator = .{ .ptr = undefined, .vtable = &vtable };

const vtable: Allocator.VTable = .{ .alloc = alloc, .resize = resize, .remap = remap, .free = free };

fn alloc(_: *anyopaque, len: usize, alignment: Alignment, _: usize) ?[*]u8 {
    const actual_len = @max(len +| @sizeOf(usize), alignment.toByteUnits());
    const slot_size = math.ceilPowerOfTwo(usize, actual_len) catch return null;
    const class = math.log2(slot_size) - min_class;
    if (class < size_class_count) {
        live += slot_size;
        if (frees[class] != 0) {
            const top = frees[class];
            frees[class] = @as(*usize, @ptrFromInt(top + (slot_size - @sizeOf(usize)))).*;
            return @ptrFromInt(top);
        }
        const next = next_addrs[class];
        if (next % bigpage_size == 0) {
            const page = allocBigPages(1);
            if (page == 0) {
                live -= slot_size;
                return null;
            }
            next_addrs[class] = page + slot_size;
            return @ptrFromInt(page);
        }
        next_addrs[class] = next + slot_size;
        return @ptrFromInt(next);
    }
    const address = allocBigPages(bigPagesNeeded(actual_len));
    if (address == 0) return null;
    live += math.ceilPowerOfTwoAssert(usize, bigPagesNeeded(actual_len)) * bigpage_size;
    return @ptrFromInt(address);
}

fn resize(_: *anyopaque, buf: []u8, alignment: Alignment, new_len: usize, _: usize) bool {
    const buf_align = alignment.toByteUnits();
    const old_actual_len = @max(buf.len + @sizeOf(usize), buf_align);
    const new_actual_len = @max(new_len +| @sizeOf(usize), buf_align);
    const old_slot = math.ceilPowerOfTwoAssert(usize, old_actual_len);
    if (math.log2(old_slot) - min_class < size_class_count) {
        const new_slot = math.ceilPowerOfTwo(usize, new_actual_len) catch return false;
        return old_slot == new_slot;
    }
    const old_pages = math.ceilPowerOfTwoAssert(usize, bigPagesNeeded(old_actual_len));
    const new_pages = math.ceilPowerOfTwo(usize, bigPagesNeeded(new_actual_len)) catch return false;
    return old_pages == new_pages;
}

fn remap(context: *anyopaque, memory: []u8, alignment: Alignment, new_len: usize, return_address: usize) ?[*]u8 {
    return if (resize(context, memory, alignment, new_len, return_address)) memory.ptr else null;
}

fn free(_: *anyopaque, buf: []u8, alignment: Alignment, _: usize) void {
    const actual_len = @max(buf.len + @sizeOf(usize), alignment.toByteUnits());
    const slot_size = math.ceilPowerOfTwoAssert(usize, actual_len);
    const class = math.log2(slot_size) - min_class;
    const address = @intFromPtr(buf.ptr);
    if (class < size_class_count) {
        live -= slot_size;
        @as(*usize, @ptrFromInt(address + (slot_size - @sizeOf(usize)))).* = frees[class];
        frees[class] = address;
        return;
    }
    const pages = math.ceilPowerOfTwoAssert(usize, bigPagesNeeded(actual_len));
    const big_class = math.log2(pages);
    live -= pages * bigpage_size;
    @as(*usize, @ptrFromInt(address + (pages * bigpage_size - @sizeOf(usize)))).* = big_frees[big_class];
    big_frees[big_class] = address;
}

inline fn bigPagesNeeded(byte_count: usize) usize {
    return (byte_count + (bigpage_size + (@sizeOf(usize) - 1))) / bigpage_size;
}

fn allocBigPages(n: usize) usize {
    const pages = math.ceilPowerOfTwoAssert(usize, n);
    const class = math.log2(pages);
    if (big_frees[class] != 0) {
        const top = big_frees[class];
        big_frees[class] = @as(*usize, @ptrFromInt(top + (pages * bigpage_size - @sizeOf(usize)))).*;
        return top;
    }
    const bytes = pages * bigpage_size;
    if (reserve_end - reserve_start < bytes) {
        const size = @wasmMemorySize(0) * wasm_page_size;
        // The reserve continues at the end of memory only when nothing else
        // grew it since (then the old reserve is extended, not lost).
        const contiguous = reserve_end == size;
        const missing = if (contiguous) bytes - (reserve_end - reserve_start) else bytes;
        const step = @max(missing, min_step, size / 8);
        const grow_pages = std.mem.alignForward(usize, step, wasm_page_size) / wasm_page_size;
        var previous = @wasmMemoryGrow(0, grow_pages);
        var grown = grow_pages;
        if (previous == -1) {
            // Not that much room: just what is missing.
            grown = std.mem.alignForward(usize, missing, wasm_page_size) / wasm_page_size;
            previous = @wasmMemoryGrow(0, grown);
            if (previous == -1) return 0;
        }
        const start: usize = @as(usize, @intCast(previous)) * wasm_page_size;
        if (!contiguous or reserve_start == reserve_end) reserve_start = start;
        reserve_end = start + grown * wasm_page_size;
    }
    const address = reserve_start;
    reserve_start += bytes;
    return address;
}

test "wasm_heap: allocations of every size class are usable and reused" {
    if (!builtin.cpu.arch.isWasm()) return error.SkipZigTest;
    var sizes = [_]usize{ 1, 7, 8, 100, 4000, 70_000, 300_000, 5_000_000 };
    const before = liveBytes();
    for (sizes) |size| {
        const block = try allocator.alloc(u8, size);
        try std.testing.expect(liveBytes() >= before + size);
        @memset(block, 0xAB);
        allocator.free(block);
        const again = try allocator.alloc(u8, size);
        try std.testing.expectEqual(block.ptr, again.ptr);
        allocator.free(again);
        try std.testing.expectEqual(before, liveBytes());
    }
    _ = &sizes;
}
