//! Object streams inflated on a helper thread. A loaded document queues its
//! object streams here; the helper inflates them while the caller goes on,
//! and the caller takes each result when it first reads the container. A
//! container the helper has not started is taken back and inflated by the
//! caller as before, so the helper only ever saves time.
//!
//! Jobs live in their document's memory: `take` (or `cancel`, when the
//! document is freed) removes a queued job under the lock and waits for a
//! running one, so the helper never touches a freed job.
//! Off unless `BM_PDF_PREFETCH=1`: on a shared machine, waking the helper
//! and handing results across cores cost more than the caller saved on
//! the benchmark files (most object streams inflate in a few microseconds).
const std = @import("std");
const builtin = @import("builtin");
const inflate = @import("inflate.zig");

pub const supported = builtin.os.tag == .linux and !builtin.cpu.arch.isWasm() and builtin.link_libc and !builtin.single_threaded;

const queued: u32 = 0;
const running: u32 = 1;
const done: u32 = 2;
const failed: u32 = 3;
const taken: u32 = 4;

pub const Job = struct {
    /// The zlib stream (a view of the document's bytes).
    input: []const u8,
    /// Where the helper inflates to: output that does not fit fails the job.
    buffer: []u8,
    limit: usize,
    state: std.atomic.Value(u32) = .init(queued),
    output: []const u8 = &.{},
};

const capacity = 64;
var queue: [capacity]*Job = undefined;
var queue_length: usize = 0;
var lock = std.atomic.Value(bool).init(false);
var wake = std.atomic.Value(u32).init(0);
var sleeping = std.atomic.Value(bool).init(false);
/// 0: not started, 1: running, 2: unavailable.
var started = std.atomic.Value(u8).init(0);

fn acquire() void {
    while (lock.cmpxchgWeak(false, true, .acquire, .monotonic) != null) std.atomic.spinLoopHint();
}

fn release() void {
    lock.store(false, .release);
}

/// Set by this file's test, which runs the helper without the variable.
var forced_on = false;

/// Whether the helper runs (starting it on first use).
pub fn available() bool {
    if (!supported) return false;
    switch (started.load(.acquire)) {
        1 => return true,
        2 => return false,
        else => {},
    }
    if (started.cmpxchgStrong(0, 2, .acq_rel, .acquire) != null) return started.load(.acquire) == 1;
    if (!(builtin.is_test and forced_on)) {
        const value = std.c.getenv("BM_PDF_PREFETCH") orelse return false;
        if (!std.mem.eql(u8, std.mem.span(value), "1")) return false;
    }
    if (!@import("warm_pool.zig").pinLibrary()) return false;
    const thread = std.Thread.spawn(.{ .stack_size = 1024 * 1024 }, work, .{}) catch return false;
    thread.detach();
    started.store(1, .release);
    return true;
}

/// Queues `jobs`, as many as fit; the rest stay `queued` and are inflated by
/// their callers (`take` finds them in no queue and returns null).
pub fn submit(jobs: []const *Job) void {
    if (jobs.len == 0) return;
    acquire();
    for (jobs) |job| {
        if (queue_length == capacity) break;
        queue[queue_length] = job;
        queue_length += 1;
    }
    release();
    _ = wake.fetchAdd(1, .seq_cst);
    if (sleeping.load(.seq_cst)) _ = std.os.linux.futex_3arg(&wake.raw, .{ .cmd = .WAKE, .private = true }, 1);
}

/// The inflated bytes of `job`, waiting for the helper if it is at work on
/// it; null when the caller must inflate (not started, or failed).
pub fn take(job: *Job) ?[]const u8 {
    // Without the lock: the helper skips a job taken back here (it stays
    // queued until the helper or `cancel` removes it).
    if (job.state.cmpxchgStrong(queued, taken, .acq_rel, .acquire) == null) return null;
    return wait(job, patience);
}

/// How long a reader waits for a job the helper is at work on before
/// inflating it itself (the helper may have been descheduled).
const patience = 30 * std.time.ns_per_us;

fn wait(job: *Job, limit: ?u64) ?[]const u8 {
    const start = now();
    var spins: usize = 0;
    while (true) : (spins += 1) {
        switch (job.state.load(.acquire)) {
            done => {
                job.state.store(taken, .monotonic);
                return job.output;
            },
            failed, taken => return null,
            else => {
                std.atomic.spinLoopHint();
                if (spins % 64 != 63) continue;
                const elapsed = now() -% start;
                if (limit) |bound| if (elapsed > bound) return null;
                if (elapsed > patience) std.Thread.yield() catch {};
            },
        }
    }
}

fn now() u64 {
    var time: std.c.timespec = undefined;
    _ = std.c.clock_gettime(.MONOTONIC, &time);
    return @as(u64, @intCast(time.sec)) * std.time.ns_per_s + @as(u64, @intCast(time.nsec));
}

/// Makes sure the helper is done with `job` before its memory goes.
pub fn cancel(job: *Job) void {
    acquire();
    for (queue[0..queue_length], 0..) |item, index| if (item == job) {
        std.mem.copyForwards(*Job, queue[index .. queue_length - 1], queue[index + 1 .. queue_length]);
        queue_length -= 1;
        break;
    };
    _ = job.state.cmpxchgStrong(queued, taken, .acq_rel, .monotonic);
    release();
    _ = wait(job, null);
}

fn work() void {
    while (true) {
        const seen = wake.load(.acquire);
        while (true) {
            acquire();
            if (queue_length == 0) {
                release();
                break;
            }
            // The latest queued first: callers tend to read containers in
            // the order they were queued.
            queue_length -= 1;
            const job = queue[queue_length];
            // Under the lock, so `cancel` (which removes the job under it)
            // either finds it running or out of reach.
            if (job.state.cmpxchgStrong(queued, running, .acq_rel, .monotonic) != null) {
                release();
                continue;
            }
            release();
            var fixed = std.heap.FixedBufferAllocator.init(job.buffer);
            if (inflate.zlib(fixed.allocator(), job.input, job.limit)) |output| {
                job.output = output;
                job.state.store(done, .release);
            } else |_| job.state.store(failed, .release);
        }
        sleeping.store(true, .seq_cst);
        _ = std.os.linux.futex_4arg(&wake.raw, .{ .cmd = .WAIT, .private = true }, seen, null);
        sleeping.store(false, .seq_cst);
    }
}

test "queued jobs are inflated by the helper or handed back" {
    if (!supported) return;
    const text = comptime blk: {
        var repeated: []const u8 = "";
        for (0..50) |_| repeated = repeated ++ "object stream text ";
        break :blk repeated;
    };
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    const compressed = try @import("filters.zig").compress(arena.allocator(), arena.allocator(), text);
    var buffers: [8][4096]u8 = undefined;
    var jobs: [8]Job = undefined;
    var pointers: [8]*Job = undefined;
    for (&jobs, &buffers, &pointers) |*job, *buffer, *pointer| {
        job.* = .{ .input = compressed, .buffer = buffer, .limit = 1 << 20 };
        pointer.* = job;
    }
    // The helper is off by default; the test turns it on.
    forced_on = true;
    // Earlier tests may have found it off.
    _ = started.cmpxchgStrong(2, 0, .acq_rel, .acquire);
    if (!available()) return;
    submit(&pointers);
    for (&jobs) |*job| if (take(job)) |output| try std.testing.expectEqualStrings(text, output);
    var small: [16]u8 = undefined;
    var overflow = Job{ .input = compressed, .buffer = &small, .limit = 1 << 20 };
    submit(&.{&overflow});
    while (overflow.state.load(.acquire) == queued) std.Thread.yield() catch {};
    try std.testing.expect(take(&overflow) == null);
}
