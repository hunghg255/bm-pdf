//! A single-threaded bump arena with the interface of
//! `std.heap.ArenaAllocator` used here (init, allocator, deinit). The std
//! arena is safe to share across threads and pays for it with atomic
//! operations on every allocation; every arena here belongs to one call on
//! one thread.
const std = @import("std");
const Allocator = std.mem.Allocator;
const Alignment = std.mem.Alignment;

pub const Arena = struct {
    child_allocator: Allocator,
    /// The chunk being filled; earlier chunks follow its `previous` links.
    current: ?*Chunk = null,
    /// Free bytes of `current`: [next, end).
    next: usize = 0,
    end: usize = 0,

    const Chunk = struct {
        previous: ?*Chunk,
        /// Whole allocation, this header included.
        size: usize,
    };

    const first_size = 4096;
    const header = std.mem.alignForward(usize, @sizeOf(Chunk), 16);

    pub fn init(child_allocator: Allocator) Arena {
        return .{ .child_allocator = child_allocator };
    }

    pub fn deinit(self: Arena) void {
        var chunk = self.current;
        while (chunk) |node| {
            chunk = node.previous;
            const bytes: [*]u8 = @ptrCast(node);
            self.child_allocator.rawFree(bytes[0..node.size], .@"16", @returnAddress());
        }
    }

    pub fn allocator(self: *Arena) Allocator {
        return .{ .ptr = self, .vtable = &vtable };
    }

    const vtable: Allocator.VTable = .{ .alloc = alloc, .resize = resize, .remap = remap, .free = free };

    /// `n` items of `T` straight from the arena. Allocator.alloc reaches
    /// the same bump through a generic wrapper and the vtable, which small
    /// builds (WebAssembly) call rather than inline: more than the bump.
    pub fn allocSlice(self: *Arena, comptime T: type, n: usize) Allocator.Error![]T {
        const size = std.math.mul(usize, @sizeOf(T), n) catch return error.OutOfMemory;
        const bytes = alloc(self, size, .of(T), 0) orelse return error.OutOfMemory;
        const items: [*]T = @ptrCast(@alignCast(bytes));
        return items[0..n];
    }

    /// A copy of `items` in the arena (Allocator.dupe without the wrapper).
    pub fn dupe(self: *Arena, comptime T: type, items: []const T) Allocator.Error![]T {
        const copy = try self.allocSlice(T, items.len);
        @memcpy(copy, items);
        return copy;
    }

    fn alloc(context: *anyopaque, n: usize, alignment: Alignment, _: usize) ?[*]u8 {
        const self: *Arena = @ptrCast(@alignCast(context));
        const start = alignment.forward(self.next);
        if (start <= self.end and self.end - start >= n) {
            self.next = start + n;
            return @ptrFromInt(start);
        }
        return self.grow(n, alignment);
    }

    fn grow(self: *Arena, n: usize, alignment: Alignment) ?[*]u8 {
        const previous_size = if (self.current) |chunk| chunk.size else first_size / 2;
        const needed = std.math.add(usize, header + alignment.toByteUnits(), n) catch return null;
        const size = @max(needed, previous_size +| previous_size / 2);
        // Raw: the safety fill of a whole chunk would cost more than the
        // allocations it serves.
        const raw = self.child_allocator.rawAlloc(size, .@"16", @returnAddress()) orelse return null;
        const bytes = raw[0..size];
        const chunk: *Chunk = @ptrCast(@alignCast(bytes.ptr));
        chunk.* = .{ .previous = self.current, .size = size };
        self.current = chunk;
        const base = @intFromPtr(bytes.ptr);
        const start = alignment.forward(base + header);
        self.next = start + n;
        self.end = base + size;
        return @ptrFromInt(start);
    }

    fn resize(context: *anyopaque, memory: []u8, _: Alignment, new_len: usize, _: usize) bool {
        const self: *Arena = @ptrCast(@alignCast(context));
        const start = @intFromPtr(memory.ptr);
        if (start + memory.len != self.next) return new_len <= memory.len;
        if (new_len <= memory.len) {
            self.next = start + new_len;
            return true;
        }
        if (self.end - start < new_len) return false;
        self.next = start + new_len;
        return true;
    }

    fn remap(context: *anyopaque, memory: []u8, alignment: Alignment, new_len: usize, return_address: usize) ?[*]u8 {
        return if (resize(context, memory, alignment, new_len, return_address)) memory.ptr else null;
    }

    fn free(context: *anyopaque, memory: []u8, _: Alignment, _: usize) void {
        const self: *Arena = @ptrCast(@alignCast(context));
        const start = @intFromPtr(memory.ptr);
        if (start + memory.len == self.next) self.next = start;
    }
};

test "the arena grows, resizes its last allocation in place and frees everything at once" {
    var arena = Arena.init(std.testing.allocator);
    defer arena.deinit();
    const allocator = arena.allocator();
    var total: usize = 0;
    for (0..2000) |index| {
        const bytes = try allocator.alloc(u8, index % 97 + 1);
        @memset(bytes, @intCast(index % 251));
        total += bytes.len;
        const wide = try allocator.alignedAlloc(u64, .@"64", 3);
        try std.testing.expect(@intFromPtr(wide.ptr) % 64 == 0);
    }
    const typed = try arena.allocSlice(u64, 5);
    try std.testing.expect(@intFromPtr(typed.ptr) % @alignOf(u64) == 0 and typed.len == 5);
    try std.testing.expectEqualStrings("copy", try arena.dupe(u8, "copy"));
    try std.testing.expectEqual(@as(usize, 0), (try arena.allocSlice(u32, 0)).len);
    var list: std.ArrayList(u32) = .empty;
    for (0..10_000) |value| try list.append(allocator, @intCast(value));
    for (list.items, 0..) |value, index| try std.testing.expectEqual(index, value);
    const big = try allocator.alloc(u8, 1 << 20);
    big[big.len - 1] = 1;
    allocator.free(big);
    try std.testing.expect(total > 0);
}
