//! Blocks of 64 KiB to 8 MiB whose pages are already faulted in.
//!
//! A document's memory (the copied input, its arenas, a saved file) goes
//! back to the allocator only when JS garbage-collects the document, so a
//! program that loads, edits and saves one document after another keeps
//! asking for fresh pages. On Linux, and in virtual machines especially,
//! the first write to each fresh 4 KiB page costs a fault and the zeroing
//! of the page, which for a few megabytes can cost more than the PDF work
//! itself. Here a background thread maps and faults in blocks of the sizes
//! that were asked for recently, before they are needed, and freed blocks
//! are kept for the next request of their size. The thread does the work
//! the kernel would otherwise do on the caller's thread; it sleeps while
//! the reserve is full. `BM_PDF_PREFAULT=0` turns the thread off (freed
//! blocks are still reused).
const std = @import("std");
const builtin = @import("builtin");

const supported = builtin.os.tag == .linux and !builtin.cpu.arch.isWasm() and builtin.link_libc and !builtin.single_threaded;
const backing = if (builtin.link_libc) std.heap.c_allocator else std.heap.page_allocator;
const page = std.heap.page_size_min;

pub const min_block = 64 * 1024;
pub const max_block = 8 * 1024 * 1024;
/// 64 KiB steps up to 1 MiB, then 256 KiB steps up to 8 MiB.
const small_classes = 16;
const class_count = small_classes + 28;
const per_class = 32;
/// Bytes kept mapped and unused, prepared or freed.
const reserve_limit = 64 * 1024 * 1024;

fn classOf(length: usize) ?u8 {
    if (length < min_block or length > max_block) return null;
    if (length <= 1024 * 1024) return @intCast((length + 64 * 1024 - 1) / (64 * 1024) - 1);
    return @intCast(small_classes + (length - 1024 * 1024 + 256 * 1024 - 1) / (256 * 1024) - 1);
}

/// The largest size class of at most `length` bytes (`length >= min_block`).
fn largestClassWithin(length: usize) u8 {
    if (length >= max_block) return class_count - 1;
    if (length < 1024 * 1024 + 256 * 1024) return @intCast(@min(length, 1024 * 1024) / (64 * 1024) - 1);
    return @intCast(small_classes + (length - 1024 * 1024) / (256 * 1024) - 1);
}

fn classSize(class: u8) usize {
    if (class < small_classes) return (@as(usize, class) + 1) * 64 * 1024;
    return 1024 * 1024 + (@as(usize, class) - small_classes + 1) * 256 * 1024;
}

const Block = [*]align(page) u8;

var lock = std.atomic.Value(bool).init(false);
var ready: [class_count][per_class]Block = undefined;
var ready_count: [class_count]u8 = @splat(0);
/// How many blocks of each size the thread keeps prepared: raised by each
/// request the reserve could not serve, lowered when the size is evicted.
var target: [class_count]u8 = @splat(0);
/// When each size was last asked for, in requests.
var last_use: [class_count]u64 = @splat(0);
var clock: u64 = 0;
/// Bytes held ready, plus those the thread is preparing.
var reserve_bytes: usize = 0;
/// The size class of each block handed out: a block keeps its size when
/// the caller shrinks it.
var live: std.AutoHashMapUnmanaged(usize, u8) = .empty;

var started = std.atomic.Value(u8).init(0); // 0 not yet, 1 running, 2 off
var wake = std.atomic.Value(u32).init(0);

fn acquire() void {
    while (lock.cmpxchgWeak(false, true, .acquire, .monotonic) != null) std.atomic.spinLoopHint();
}

fn release() void {
    lock.store(false, .release);
}

fn mapBlock(size: usize) ?Block {
    const mapping = std.posix.mmap(null, size, .{ .READ = true, .WRITE = true }, .{ .TYPE = .PRIVATE, .ANONYMOUS = true }, -1, 0) catch return null;
    return mapping.ptr;
}

fn unmapBlock(block: Block, size: usize) void {
    std.posix.munmap(block[0..size]);
}

/// Blocks to unmap, left to the thread: unmapping costs the caller a TLB
/// shootdown on every CPU the process runs on, and the garbage collector
/// frees documents in bursts of hundreds of blocks.
var doomed_blocks: [256]Block = undefined;
var doomed_sizes: [256]usize = undefined;
var doomed_count: usize = 0;

/// Unmaps `block` on the thread when it runs (else here).
fn retireBlock(block: Block, size: usize) void {
    if (started.load(.monotonic) == 1) {
        acquire();
        const queued = doomed_count < doomed_blocks.len;
        if (queued) {
            doomed_blocks[doomed_count] = block;
            doomed_sizes[doomed_count] = size;
            doomed_count += 1;
        }
        release();
        if (queued) {
            signal();
            return;
        }
    }
    unmapBlock(block, size);
}

/// On the thread: unmaps what `retire` queued.
fn unmapDoomed() void {
    while (true) {
        var blocks: [32]Block = undefined;
        var sizes: [32]usize = undefined;
        acquire();
        const count = @min(doomed_count, blocks.len);
        doomed_count -= count;
        @memcpy(blocks[0..count], doomed_blocks[doomed_count..][0..count]);
        @memcpy(sizes[0..count], doomed_sizes[doomed_count..][0..count]);
        release();
        if (count == 0) return;
        for (blocks[0..count], sizes[0..count]) |block, size| unmapBlock(block, size);
    }
}

/// Blocks taken out of the reserve under the lock, unmapped after it.
const Evicted = struct {
    blocks: [64]Block = undefined,
    sizes: [64]usize = undefined,
    count: usize = 0,

    fn unmap(self: *const Evicted) void {
        for (self.blocks[0..self.count], self.sizes[0..self.count]) |block, size| unmapBlock(block, size);
    }

    fn retire(self: *const Evicted) void {
        for (self.blocks[0..self.count], self.sizes[0..self.count]) |block, size| retireBlock(block, size);
    }
};

/// Under the lock: frees room for `size` bytes of `class` by evicting blocks
/// of sizes asked for less recently. False when that is not enough.
fn makeRoom(class: u8, size: usize, evicted: *Evicted) bool {
    while (reserve_bytes + size > reserve_limit) {
        var victim: ?u8 = null;
        for (0..class_count) |index| {
            const candidate: u8 = @intCast(index);
            if (candidate == class or ready_count[candidate] == 0 or last_use[candidate] >= last_use[class]) continue;
            if (victim == null or last_use[candidate] < last_use[victim.?]) victim = candidate;
        }
        const chosen = victim orelse return false;
        if (evicted.count == evicted.blocks.len) return false;
        ready_count[chosen] -= 1;
        target[chosen] = @min(target[chosen], ready_count[chosen]);
        reserve_bytes -= classSize(chosen);
        evicted.blocks[evicted.count] = ready[chosen][ready_count[chosen]];
        evicted.sizes[evicted.count] = classSize(chosen);
        evicted.count += 1;
    }
    return true;
}

fn startThread() void {
    if (started.load(.acquire) != 0) return;
    if (started.cmpxchgStrong(0, 2, .acq_rel, .acquire) != null) return;
    if (std.c.getenv("BM_PDF_PREFAULT")) |value| if (std.mem.eql(u8, std.mem.span(value), "0")) return;
    if (!pinLibrary()) return;
    // The stack must also hold the thread's static TLS.
    const thread = std.Thread.spawn(.{ .stack_size = 1024 * 1024 }, work, .{}) catch return;
    thread.detach();
    started.store(1, .release);
}

const DlInfo = extern struct { fname: ?[*:0]const u8, fbase: ?*anyopaque, sname: ?[*:0]const u8, saddr: ?*anyopaque };
extern "c" fn dladdr(address: *const anyopaque, info: *DlInfo) c_int;

/// The thread runs this library's code until the process exits, so a
/// library (the Node addon, which Node may unload with the last worker
/// thread that loaded it) is kept loaded from here on.
pub fn pinLibrary() bool {
    if (builtin.output_mode != .Lib) return true;
    var info: DlInfo = undefined;
    if (dladdr(@ptrCast(&pinLibrary), &info) == 0) return false;
    const name = info.fname orelse return false;
    return std.c.dlopen(name, .{ .LAZY = true, .NOLOAD = true, .NODELETE = true }) != null;
}

/// Set by the thread while it sleeps: a wake-up needs a system call only then.
var sleeping = std.atomic.Value(bool).init(false);

fn signal() void {
    if (started.load(.monotonic) != 1) return;
    _ = wake.fetchAdd(1, .seq_cst);
    if (!sleeping.load(.seq_cst)) return;
    _ = std.os.linux.futex_3arg(&wake.raw, .{ .cmd = .WAKE, .private = true }, 1);
}

/// Picks a size the reserve is short of and books room for one block of it.
fn claimShortClass(skipped: *std.StaticBitSet(class_count), evicted: *Evicted) ?u8 {
    acquire();
    defer release();
    for (0..class_count) |index| {
        const class: u8 = @intCast(index);
        if (skipped.isSet(class) or ready_count[class] >= target[class]) continue;
        if (!makeRoom(class, classSize(class), evicted)) {
            skipped.set(class);
            continue;
        }
        reserve_bytes += classSize(class);
        return class;
    }
    return null;
}

fn work() void {
    while (true) {
        const seen = wake.load(.acquire);
        unmapDoomed();
        var skipped = std.StaticBitSet(class_count).empty;
        while (true) {
            var evicted: Evicted = .{};
            const claimed = claimShortClass(&skipped, &evicted);
            evicted.unmap();
            const class = claimed orelse break;
            const size = classSize(class);
            const block = mapBlock(size);
            if (block) |mapped| {
                const MADV_POPULATE_WRITE = 23;
                _ = std.os.linux.madvise(mapped, size, MADV_POPULATE_WRITE);
            }
            acquire();
            if (block != null and ready_count[class] < per_class) {
                ready[class][ready_count[class]] = block.?;
                ready_count[class] += 1;
                release();
                continue;
            }
            reserve_bytes -= size;
            release();
            if (block) |mapped| unmapBlock(mapped, size);
            if (block == null) break;
        }
        // Announced before the futex checks `wake`, so a signal after this
        // store either changes `wake` first (no sleep) or sees the flag.
        sleeping.store(true, .seq_cst);
        _ = std.os.linux.futex_4arg(&wake.raw, .{ .cmd = .WAIT, .private = true }, seen, null);
        sleeping.store(false, .seq_cst);
    }
}

fn pooled(length: usize, alignment: std.mem.Alignment) bool {
    return supported and alignment.toByteUnits() <= page and classOf(length) != null;
}

fn alloc(_: *anyopaque, length: usize, alignment: std.mem.Alignment, return_address: usize) ?[*]u8 {
    if (!pooled(length, alignment)) return backing.rawAlloc(length, alignment, return_address);
    const class = classOf(length).?;
    const size = classSize(class);
    startThread();
    acquire();
    clock += 1;
    last_use[class] = clock;
    var block: ?Block = null;
    var excess: usize = 0;
    if (ready_count[class] > 0) {
        ready_count[class] -= 1;
        block = ready[class][ready_count[class]];
        reserve_bytes -= size;
    } else {
        if (target[class] < per_class) target[class] += 1;
        // A larger block, its tail unmapped, is still faulted in.
        for (class + 1..class_count) |index| {
            const larger: u8 = @intCast(index);
            if (ready_count[larger] == 0) continue;
            ready_count[larger] -= 1;
            block = ready[larger][ready_count[larger]];
            reserve_bytes -= classSize(larger);
            excess = classSize(larger) - size;
            break;
        }
    }
    // The tail of a larger block goes back to the reserve as blocks of
    // smaller sizes, already faulted in (unmapping it would throw away the
    // thread's work and make it fault the same bytes in again).
    var tail: Evicted = .{};
    if (block) |found| {
        var at = size;
        var rest = excess;
        while (rest >= min_block) {
            const piece = largestClassWithin(rest);
            const piece_size = classSize(piece);
            const piece_block: Block = @alignCast(found + at);
            if (ready_count[piece] < per_class) {
                ready[piece][ready_count[piece]] = piece_block;
                ready_count[piece] += 1;
                reserve_bytes += piece_size;
            } else if (tail.count < tail.blocks.len) {
                tail.blocks[tail.count] = piece_block;
                tail.sizes[tail.count] = piece_size;
                tail.count += 1;
            } else break;
            at += piece_size;
            rest -= piece_size;
        }
        if (rest != 0) {
            // Whatever is left (never more than the pieces could not take).
            if (tail.count < tail.blocks.len) {
                tail.blocks[tail.count] = @alignCast(found + at);
                tail.sizes[tail.count] = rest;
                tail.count += 1;
            }
        }
    }
    const short = ready_count[class] < target[class];
    release();
    tail.retire();
    if (short) signal();
    const result = block orelse mapBlock(size) orelse return null;
    acquire();
    const registered = live.put(backing, @intFromPtr(result), class);
    release();
    registered catch {
        unmapBlock(result, size);
        return null;
    };
    return result;
}

fn resize(_: *anyopaque, memory: []u8, alignment: std.mem.Alignment, new_length: usize, return_address: usize) bool {
    const was = pooled(memory.len, alignment);
    const will = pooled(new_length, alignment);
    if (was or will) {
        if (!was or !will) return false;
        acquire();
        const class = live.get(@intFromPtr(memory.ptr));
        release();
        return new_length <= classSize(class.?);
    }
    return backing.rawResize(memory, alignment, new_length, return_address);
}

fn remap(context: *anyopaque, memory: []u8, alignment: std.mem.Alignment, new_length: usize, return_address: usize) ?[*]u8 {
    if (pooled(memory.len, alignment) or pooled(new_length, alignment)) return if (resize(context, memory, alignment, new_length, return_address)) memory.ptr else null;
    return backing.rawRemap(memory, alignment, new_length, return_address);
}

fn free(_: *anyopaque, memory: []u8, alignment: std.mem.Alignment, return_address: usize) void {
    if (!pooled(memory.len, alignment)) return backing.rawFree(memory, alignment, return_address);
    const block: Block = @alignCast(memory.ptr);
    var evicted: Evicted = .{};
    acquire();
    const class = live.fetchRemove(@intFromPtr(block)).?.value;
    const size = classSize(class);
    const kept = ready_count[class] < per_class and makeRoom(class, size, &evicted);
    if (kept) {
        ready[class][ready_count[class]] = block;
        ready_count[class] += 1;
        reserve_bytes += size;
    } else if (target[class] > 0) {
        // Freed blocks of this size are more than the reserve holds: the
        // thread need not prepare as many (the garbage collector frees
        // documents in bursts that refill the reserve).
        target[class] -= 1;
    }
    release();
    evicted.retire();
    if (!kept) retireBlock(block, size);
}

/// The C allocator, with blocks of 64 KiB to 8 MiB served from the reserve.
pub const allocator: std.mem.Allocator = if (supported) .{ .ptr = undefined, .vtable = &.{ .alloc = alloc, .resize = resize, .remap = remap, .free = free } } else backing;

test "size classes cover their range" {
    try std.testing.expectEqual(@as(?u8, null), classOf(min_block - 1));
    try std.testing.expectEqual(@as(?u8, 0), classOf(min_block));
    try std.testing.expectEqual(@as(usize, 1024 * 1024), classSize(classOf(1024 * 1024).?));
    try std.testing.expectEqual(@as(usize, 1024 * 1024 + 256 * 1024), classSize(classOf(1024 * 1024 + 1).?));
    try std.testing.expectEqual(@as(usize, max_block), classSize(classOf(max_block).?));
    try std.testing.expectEqual(@as(?u8, null), classOf(max_block + 1));
    var length: usize = min_block;
    while (length <= max_block) : (length += 4093) {
        const size = classSize(classOf(length).?);
        try std.testing.expect(size >= length and size - length < 256 * 1024);
    }
}

test "pooled blocks are writable, resize within their class and are reused" {
    const a = allocator;
    var list: std.ArrayList(u8) = .empty;
    defer list.deinit(a);
    for (0..3 * min_block + 5) |index| try list.append(a, @truncate(index));
    for (list.items, 0..) |byte, index| try std.testing.expectEqual(@as(u8, @truncate(index)), byte);
    for (0..20) |_| {
        const block = try a.alloc(u8, 200 * 1024);
        @memset(block, 3);
        try std.testing.expect(a.resize(block, 195 * 1024));
        try std.testing.expect(!a.resize(block[0 .. 195 * 1024], 300 * 1024));
        try std.testing.expect(a.resize(block[0 .. 195 * 1024], 70 * 1024));
        try std.testing.expect(a.resize(block[0 .. 70 * 1024], 256 * 1024));
        const whole = block.ptr[0 .. 256 * 1024];
        try std.testing.expect(!a.resize(whole, 256 * 1024 + 1));
        try std.testing.expect(!a.resize(whole, min_block - 1));
        @memset(whole, 4);
        a.free(whole);
    }
    const aligned = try a.alignedAlloc(u8, .fromByteUnits(2 * page), min_block);
    a.free(aligned);
}
