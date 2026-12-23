const std = @import("std");
pub const objects = @import("objects.zig");
pub const Object = objects.Object;
pub const Ref = objects.Ref;
const Parser = objects.Parser;
const Allocator = std.mem.Allocator;
const filters = @import("filters.zig");
const prefetch = @import("prefetch.zig");

pub const Indirect = struct {
    offset: usize,
    generation: u16,
    active: bool,
    loading: bool = false,
    value: ?Object = null,
    /// What `value` contains, when resolve parsed it (see objects.Summary).
    summary: objects.Summary = .unknown,
    compressed: ?struct { container: u32, index: u32 } = null,
    revision: usize = 0,
};

const ObjectStream = struct { data: []const u8, ids: []u32, offsets: []usize, first: usize };

/// A multiplicative hash for object numbers, folded so that the low bits
/// (the table index) depend on every bit of the key: a fraction of wyhash's
/// cost, and sparse numbers (multiples of a power of two) still spread.
pub const IdContext = struct {
    pub fn hash(_: IdContext, key: u32) u64 {
        const product = @as(u64, key) *% 0x9E3779B97F4A7C15;
        return product ^ (product >> 29);
    }
    pub fn eql(_: IdContext, a: u32, b: u32) bool {
        return a == b;
    }
};

pub fn IdMap(comptime V: type) type {
    return std.HashMapUnmanaged(u32, V, IdContext, std.hash_map.default_max_load_percentage);
}

/// Reference -> value: references of generation 0 (nearly all) in an
/// IdTable, indexed by number, the rest in a RefMap. For maps that every
/// copied reference looks up.
pub fn RefTable(comptime V: type) type {
    return struct {
        const Self = @This();

        zero: IdTable(V) = .empty,
        other: objects.RefMap(V) = .empty,

        pub const empty: Self = .{};

        pub fn deinit(self: *Self, allocator: Allocator) void {
            self.zero.deinit(allocator);
            self.other.deinit(allocator);
            self.* = undefined;
        }

        pub fn count(self: *const Self) u32 {
            return self.zero.count() + self.other.count();
        }

        pub inline fn get(self: *const Self, key: Ref) ?V {
            return if (key.generation == 0) self.zero.get(key.id) else self.other.get(key);
        }

        pub inline fn contains(self: *const Self, key: Ref) bool {
            return if (key.generation == 0) self.zero.contains(key.id) else self.other.contains(key);
        }

        pub fn getOrPut(self: *Self, allocator: Allocator, key: Ref) !IdTable(V).GetOrPutResult {
            if (key.generation == 0) return self.zero.getOrPut(allocator, key.id);
            const result = try self.other.getOrPut(allocator, key);
            return .{ .found_existing = result.found_existing, .value_ptr = result.value_ptr };
        }

        pub fn put(self: *Self, allocator: Allocator, key: Ref, value: V) !void {
            (try self.getOrPut(allocator, key)).value_ptr.* = value;
        }

        pub fn remove(self: *Self, key: Ref) bool {
            return if (key.generation == 0) self.zero.remove(key.id) else self.other.remove(key);
        }
    };
}

/// Object number -> value, as an array indexed by number while numbers stay
/// dense (as cross-reference tables make them), with a hash map for the
/// rest: lookups are an index instead of a hash probe. The array only grows
/// to cover a number below twice the entry count plus 4096, so a file naming
/// a few huge numbers cannot make it large. Iteration visits the array in
/// ascending order, then the map.
pub fn IdTable(comptime V: type) type {
    return struct {
        const Self = @This();
        const Slot = struct { value: V, present: bool };

        dense: []Slot = &.{},
        dense_count: u32 = 0,
        sparse: IdMap(V) = .empty,

        pub const empty: Self = .{};

        pub fn deinit(self: *Self, allocator: Allocator) void {
            allocator.free(self.dense);
            self.sparse.deinit(allocator);
            self.* = undefined;
        }

        pub fn count(self: *const Self) u32 {
            return self.dense_count + self.sparse.count();
        }

        pub inline fn getPtr(self: *const Self, id: u32) ?*V {
            if (id < self.dense.len) {
                const slot = &self.dense[id];
                return if (slot.present) &slot.value else null;
            }
            return self.sparse.getPtr(id);
        }

        pub inline fn get(self: *const Self, id: u32) ?V {
            return if (self.getPtr(id)) |value| value.* else null;
        }

        pub inline fn contains(self: *const Self, id: u32) bool {
            return self.getPtr(id) != null;
        }

        /// Room for `additional` more entries numbered densely from here.
        pub fn ensureUnusedCapacity(self: *Self, allocator: Allocator, additional: u32) !void {
            _ = try self.grow(allocator, @min(self.count() +| additional, std.math.maxInt(u32) - 1));
        }

        /// Whether `id` now has a slot in the array (moving map entries the
        /// new slots cover).
        fn grow(self: *Self, allocator: Allocator, id: u32) !bool {
            if (id < self.dense.len) return true;
            const limit = @as(u64, self.count()) * 2 + 4096;
            if (id >= limit) return false;
            const length: usize = @intCast(@min(limit, @max(@as(u64, id) + 1, @as(u64, self.dense.len) * 2)));
            const old = self.dense.len;
            self.dense = try allocator.realloc(self.dense, length);
            for (self.dense[old..]) |*slot| slot.present = false;
            if (self.sparse.count() > 0) {
                var moved: std.ArrayList(u32) = .empty;
                defer moved.deinit(allocator);
                var keys = self.sparse.keyIterator();
                while (keys.next()) |key| if (key.* < length) try moved.append(allocator, key.*);
                for (moved.items) |key| {
                    self.dense[key] = .{ .value = self.sparse.get(key).?, .present = true };
                    self.dense_count += 1;
                    _ = self.sparse.remove(key);
                }
            }
            return true;
        }

        pub const GetOrPutResult = struct { found_existing: bool, value_ptr: *V };

        pub fn getOrPut(self: *Self, allocator: Allocator, id: u32) !GetOrPutResult {
            if (try self.grow(allocator, id)) {
                const slot = &self.dense[id];
                const found = slot.present;
                if (!found) {
                    slot.present = true;
                    self.dense_count += 1;
                }
                return .{ .found_existing = found, .value_ptr = &slot.value };
            }
            const result = try self.sparse.getOrPut(allocator, id);
            return .{ .found_existing = result.found_existing, .value_ptr = result.value_ptr };
        }

        pub fn put(self: *Self, allocator: Allocator, id: u32, value: V) !void {
            (try self.getOrPut(allocator, id)).value_ptr.* = value;
        }

        pub fn remove(self: *Self, id: u32) bool {
            if (id < self.dense.len) {
                const slot = &self.dense[id];
                if (!slot.present) return false;
                slot.present = false;
                self.dense_count -= 1;
                return true;
            }
            return self.sparse.remove(id);
        }

        /// Slots for ids below `length` at once, where the table would grow
        /// to cover them anyway (a cross-reference section's declared
        /// size): growing by doubling would copy the array several times
        /// and leave up to half of it unused. False (nothing done) beyond
        /// `bound`.
        pub fn reserveExact(self: *Self, allocator: Allocator, length: u32, bound: usize) !void {
            if (length <= self.dense.len or length > bound) return;
            const old = self.dense.len;
            self.dense = try allocator.realloc(self.dense, length);
            for (self.dense[old..]) |*slot| slot.present = false;
            if (self.sparse.count() > 0) {
                var moved: std.ArrayList(u32) = .empty;
                defer moved.deinit(allocator);
                var keys = self.sparse.keyIterator();
                while (keys.next()) |key| if (key.* < length) try moved.append(allocator, key.*);
                for (moved.items) |key| {
                    self.dense[key] = .{ .value = self.sparse.get(key).?, .present = true };
                    self.dense_count += 1;
                    _ = self.sparse.remove(key);
                }
            }
        }

        /// Whether every id up to `last` now has a slot in the array, for
        /// `getOrPutDense`.
        pub fn reserveDense(self: *Self, allocator: Allocator, last: u32) !bool {
            return self.grow(allocator, last);
        }

        /// `getOrPut` for an id `reserveDense` covered.
        pub inline fn getOrPutDense(self: *Self, id: u32) GetOrPutResult {
            const slot = &self.dense[id];
            const found = slot.present;
            if (!found) {
                slot.present = true;
                self.dense_count += 1;
            }
            return .{ .found_existing = found, .value_ptr = &slot.value };
        }

        pub const Entry = struct { key_ptr: *const u32, value_ptr: *V };

        pub const Iterator = struct {
            table: *const Self,
            index: usize = 0,
            key: u32 = 0,
            sparse: IdMap(V).Iterator,

            pub inline fn next(self: *Iterator) ?Entry {
                while (self.index < self.table.dense.len) {
                    const index = self.index;
                    self.index += 1;
                    const slot = &self.table.dense[index];
                    if (!slot.present) continue;
                    self.key = @intCast(index);
                    return .{ .key_ptr = &self.key, .value_ptr = &slot.value };
                }
                const entry = self.sparse.next() orelse return null;
                return .{ .key_ptr = entry.key_ptr, .value_ptr = entry.value_ptr };
            }
        };

        pub fn iterator(self: *const Self) Iterator {
            return .{ .table = self, .sparse = self.sparse.iterator() };
        }

        pub const ValueIterator = struct {
            inner: Iterator,
            pub fn next(self: *ValueIterator) ?*V {
                return if (self.inner.next()) |entry| entry.value_ptr else null;
            }
        };

        pub fn valueIterator(self: *const Self) ValueIterator {
            return .{ .inner = self.iterator() };
        }
    };
}

test "id tables reserve dense ranges, moving sparse entries in" {
    const allocator = std.testing.allocator;
    var table: IdTable(u32) = .empty;
    defer table.deinit(allocator);
    // Beyond the array while the table is empty: kept in the map.
    try table.put(allocator, 4500, 1);
    try table.put(allocator, 0x7000_0000, 2);
    for (0..300) |id| try table.put(allocator, @intCast(id), 0);
    try std.testing.expect(try table.reserveDense(allocator, 4600));
    try std.testing.expect(!try table.reserveDense(allocator, 0x7000_0000));
    const moved = table.getOrPutDense(4500);
    try std.testing.expect(moved.found_existing);
    try std.testing.expectEqual(@as(u32, 1), moved.value_ptr.*);
    const fresh = table.getOrPutDense(4600);
    try std.testing.expect(!fresh.found_existing);
    fresh.value_ptr.* = 3;
    try std.testing.expectEqual(@as(u32, 303), table.count());
    try std.testing.expectEqual(@as(u32, 3), table.get(4600).?);
    try std.testing.expectEqual(@as(u32, 2), table.get(0x7000_0000).?);
}

test "id tables keep dense and sparse numbers apart and together" {
    const allocator = std.testing.allocator;
    var table: IdTable(u64) = .empty;
    defer table.deinit(allocator);
    var reference: std.AutoHashMapUnmanaged(u32, u64) = .empty;
    defer reference.deinit(allocator);
    var state: u32 = 1;
    for (0..20000) |step| {
        state = state *% 1664525 +% 1013904223;
        // Mostly dense numbers, some huge ones, in no particular order.
        const id: u32 = if (step % 7 == 0) state | 0x4000_0000 else state % 9000;
        try table.put(allocator, id, step);
        try reference.put(allocator, id, step);
        if (step % 5 == 0) {
            const result = try table.getOrPut(allocator, id +% 1);
            if (!result.found_existing) result.value_ptr.* = 0;
            const expected = try reference.getOrPut(allocator, id +% 1);
            try std.testing.expectEqual(expected.found_existing, result.found_existing);
            if (!expected.found_existing) expected.value_ptr.* = 0;
        }
    }
    try std.testing.expectEqual(reference.count(), table.count());
    var entries = reference.iterator();
    while (entries.next()) |entry| try std.testing.expectEqual(entry.value_ptr.*, table.get(entry.key_ptr.*).?);
    try std.testing.expect(!table.contains(0x3fff_ffff));
    var seen: usize = 0;
    var previous: ?u32 = null;
    var iterator = table.iterator();
    while (iterator.next()) |entry| : (seen += 1) {
        try std.testing.expectEqual(reference.get(entry.key_ptr.*).?, entry.value_ptr.*);
        // Array entries come first, ascending.
        if (entry.key_ptr.* < table.dense.len) {
            if (previous) |last| try std.testing.expect(entry.key_ptr.* > last);
            previous = entry.key_ptr.*;
        }
    }
    try std.testing.expectEqual(reference.count(), seen);
    // Huge numbers alone never make the array large.
    var sparse_only: IdTable(u8) = .empty;
    defer sparse_only.deinit(allocator);
    for (0..100) |index| try sparse_only.put(allocator, @intCast(0x1000_0000 + index * 4096), 1);
    try std.testing.expect(sparse_only.dense.len <= 4096);
    try std.testing.expectEqual(@as(u32, 100), sparse_only.count());
}

/// `id generation obj` and a newline (std's formatted print costs several
/// times more per object).
fn writeObjectHeader(writer: *std.Io.Writer, id: u32, generation: u16) !void {
    // Generation 0 (nearly every object) straight into the buffer: an id
    // takes at most 10 bytes.
    if (generation == 0 and writer.buffer.len - writer.end >= 20 + 7) {
        try objects.writeInteger(writer, id);
        writer.buffer[writer.end..][0..7].* = " 0 obj\n".*;
        writer.end += 7;
        return;
    }
    try objects.writeInteger(writer, id);
    try writer.writeByte(' ');
    try objects.writeInteger(writer, generation);
    try writer.writeAll(" obj\n");
}

test "reference tables keep references of every generation, and remove them" {
    const allocator = std.testing.allocator;
    var table: RefTable(u32) = .empty;
    defer table.deinit(allocator);
    try table.put(allocator, .{ .id = 7 }, 1);
    try table.put(allocator, .{ .id = 7, .generation = 2 }, 2);
    try table.put(allocator, .{ .id = 0x7000_0000 }, 3);
    const again = try table.getOrPut(allocator, .{ .id = 7 });
    try std.testing.expect(again.found_existing and again.value_ptr.* == 1);
    try std.testing.expectEqual(@as(?u32, 2), table.get(.{ .id = 7, .generation = 2 }));
    try std.testing.expectEqual(@as(?u32, 3), table.get(.{ .id = 0x7000_0000 }));
    try std.testing.expectEqual(@as(?u32, null), table.get(.{ .id = 8 }));
    try std.testing.expectEqual(@as(u32, 3), table.count());
    try std.testing.expect(table.remove(.{ .id = 7 }));
    try std.testing.expect(!table.remove(.{ .id = 7 }));
    try std.testing.expect(table.remove(.{ .id = 0x7000_0000 }));
    try std.testing.expect(!table.contains(.{ .id = 7 }) and table.contains(.{ .id = 7, .generation = 2 }));
    try std.testing.expectEqual(@as(u32, 1), table.count());
}

test "object headers read the same through either path" {
    var roomy: [64]u8 = undefined;
    var writer = std.Io.Writer.fixed(&roomy);
    try writeObjectHeader(&writer, 4294967295, 0);
    try writeObjectHeader(&writer, 7, 3);
    try std.testing.expectEqualStrings("4294967295 0 obj\n7 3 obj\n", writer.buffered());
    var tight: [12]u8 = undefined;
    writer = std.Io.Writer.fixed(&tight);
    try writeObjectHeader(&writer, 12345, 0);
    try std.testing.expectEqualStrings("12345 0 obj\n", writer.buffered());
}

/// A one-entry classic cross-reference subsection:
/// `id 1\n` then `oooooooooo ggggg n \n`.
fn writeXrefEntry(writer: *std.Io.Writer, id: u32, offset: usize, generation: u16) !void {
    try objects.writeInteger(writer, id);
    var line: [23]u8 = " 1\n0000000000 00000 n \n".*;
    var rest = offset;
    var at: usize = 13;
    while (rest != 0 and at > 3) : (rest /= 10) {
        at -= 1;
        line[at] = '0' + @as(u8, @intCast(rest % 10));
    }
    var number: u32 = generation;
    at = 19;
    while (number != 0) : (number /= 10) {
        at -= 1;
        line[at] = '0' + @as(u8, @intCast(number % 10));
    }
    try writer.writeAll(&line);
}

test "object number maps stay fast for sparse numbers" {
    var map: IdMap(u32) = .empty;
    defer map.deinit(std.testing.allocator);
    for (0..20000) |index| try map.put(std.testing.allocator, @intCast(index << 12), @intCast(index));
    for (0..20000) |index| try std.testing.expectEqual(@as(?u32, @intCast(index)), map.get(@intCast(index << 12)));
}

pub const Source = struct {
    arena: @import("arena.zig").Arena,
    data: []const u8 = "",
    entries: IdTable(Indirect) = .empty,
    trailer: Object = .null,
    object_streams: IdMap(ObjectStream) = .empty,
    /// While set, objects read for the first time keep a template of their
    /// text (see `Template`): set while copying pages into another document.
    record_templates: bool = false,
    templates: IdMap(*const Template) = .empty,
    revision: usize = 0,
    decoded_bytes: usize = 0,
    string_formats: objects.StringFormats = .{},
    header_version: @import("document_format.zig").HeaderVersion = .{},
    /// Set for documents rebuilt by `recover`: references to missing or
    /// unreadable objects resolve to null, as PDF readers treat them.
    lenient: bool = false,
    /// The private copy of a large input, when it lives in huge pages.
    huge_input: ?@import("huge_pages.zig").Buffer = null,
    /// pdf-lib's `ignoreEncryption`: load encrypted files without decrypting
    /// them (strings and streams keep their encrypted bytes).
    ignore_encryption: bool = false,
    /// Cross-reference and object-stream containers: not copied on save.
    structural: IdMap(void) = .empty,
    max_id: u32 = 0,
    /// Offsets of every uncompressed object, ascending, then the input
    /// length: built on first use by `rawText`.
    object_offsets: ?[]const usize = null,
    /// Documents sharing this source's bytes (pages copied from it keep
    /// views of its stream data): the last `deinit` frees it.
    holders: u32 = 1,
    /// Object streams queued for the helper thread, by container.
    prefetched: IdMap(*prefetch.Job) = .empty,
    /// Cross-reference streams queued for the helper thread while loading,
    /// by offset, with their parsed dictionaries.
    prefetched_xref: std.AutoHashMapUnmanaged(usize, PrefetchedXref) = .empty,

    const PrefetchedXref = struct { job: *prefetch.Job, stream: Object };

    pub fn retain(self: *Source) void {
        self.holders += 1;
    }

    pub const LoadOptions = struct {
        ignore_encryption: bool = false,
        /// Keep a view of `input` instead of copying it. The caller must keep
        /// the bytes alive and unchanged for the life of the Source.
        borrow_input: bool = false,
    };

    /// Loads through the cross-reference data; if that fails for any reason
    /// other than encryption or memory, rebuilds the object table by scanning
    /// the file (as pdf-lib's sequential parser effectively does). The strict
    /// error is reported when recovery fails too.
    pub fn load(allocator: Allocator, input: []const u8) !*Source {
        return loadWithOptions(allocator, input, .{});
    }

    pub fn loadWithOptions(allocator: Allocator, input: []const u8, options: LoadOptions) !*Source {
        return loadStrict(allocator, input, options) catch |failure| switch (failure) {
            error.EncryptedPdf, error.OutOfMemory => failure,
            else => recover(allocator, input, options) catch |second| switch (second) {
                error.EncryptedPdf, error.OutOfMemory => second,
                else => failure,
            },
        };
    }

    fn loadStrict(allocator: Allocator, input: []const u8, options: LoadOptions) !*Source {
        const source = try allocator.create(Source);
        source.* = .{ .arena = .init(allocator), .ignore_encryption = options.ignore_encryption };
        errdefer source.deinit(allocator);
        const owned = source.arena.allocator();
        source.data = if (options.borrow_input) input else try source.copyInput(input);
        source.header_version = try @import("document_format.zig").readVersion(source.data);
        const marker = std.mem.lastIndexOf(u8, input, "startxref") orelse return error.MissingStartXref;
        var tail = Parser{ .allocator = owned, .data = input, .position = marker + 9 };
        var offset = try tail.readUnsigned(usize);
        try source.queueXrefStreams(offset);
        var seen: std.AutoHashMapUnmanaged(usize, void) = .empty;
        var first = true;
        while (true) {
            if (seen.contains(offset)) return error.CyclicXref;
            try seen.put(owned, offset, {});
            const trailer = try source.readXref(offset);
            if (first) {
                source.trailer = trailer;
                first = false;
            } else {
                for (trailer.dictionary) |entry| {
                    if (source.trailer.get(entry.key) == null) source.trailer = try put(owned, source.trailer, entry.key, entry.value);
                }
            }
            if (!source.ignore_encryption) if (trailer.get("Encrypt")) |encryption| if (encryption != .null) return error.EncryptedPdf;
            if (trailer.get("XRefStm")) |supplement| {
                const hybrid_offset = try supplement.unsigned();
                if (seen.contains(hybrid_offset)) return error.CyclicXref;
                try seen.put(owned, hybrid_offset, {});
                _ = try source.readXrefStream(hybrid_offset, true);
            }
            source.revision += 1;
            if (trailer.get("Prev")) |previous| offset = try previous.unsigned() else break;
        }
        // Objects are parsed on first use. Check every object header now, so
        // files whose offsets are wrong take the recovery path like before.
        try source.finishIndex(true);
        const root = source.trailer.get("Root") orelse return error.MissingCatalog;
        const catalog = try source.dereference(root);
        if (catalog != .dictionary) return error.InvalidCatalog;
        try source.repairRoot();
        try source.queueObjectStreams();
        return source;
    }

    /// Follows the chain of cross-reference streams from `start` (stopping at
    /// anything else) and queues their data for the helper thread. Their
    /// dictionaries are parsed here once; `readXrefStream` uses them.
    fn queueXrefStreams(self: *Source, start: usize) !void {
        if (comptime !prefetch.supported) return;
        if (!prefetch.available()) return;
        const allocator = self.arena.allocator();
        var jobs: std.ArrayList(*prefetch.Job) = .empty;
        var offset = start;
        while (jobs.items.len < 64 and offset < self.data.len and !self.prefetched_xref.contains(offset)) {
            var header = Parser{ .allocator = allocator, .data = self.data, .position = offset, .borrow = true };
            const reference = Ref{ .id = header.readUnsigned(u32) catch break, .generation = header.readUnsigned(u16) catch break };
            const stream = self.readObjectAt(offset, reference, 0, null) catch |failure| switch (failure) {
                error.OutOfMemory => return failure,
                else => break,
            };
            if (stream != .stream) break;
            const kind = stream.get("Type") orelse break;
            if (kind != .name or !std.mem.eql(u8, kind.name, "XRef")) break;
            const filter = stream.get("Filter") orelse break;
            if (filter != .name or !std.mem.eql(u8, filter.name, "FlateDecode")) break;
            const direct = if (stream.get("DecodeParms")) |parameters| switch (parameters) {
                .null => true,
                .dictionary => |entries| for (entries) |entry| {
                    if (entry.value == .reference) break false;
                } else true,
                else => false,
            } else true;
            if (!direct) break;
            const input = stream.stream.data;
            if (input.len < 2 or input.len > 512 * 1024) break;
            const size = @max(input.len * 16, 16384);
            const buffer = (allocator.rawAlloc(size, .@"16", @returnAddress()) orelse return error.OutOfMemory)[0..size];
            const job = try allocator.create(prefetch.Job);
            job.* = .{ .input = input, .buffer = buffer, .limit = filters.max_decoded_size };
            try self.prefetched_xref.put(allocator, offset, .{ .job = job, .stream = stream });
            try jobs.append(allocator, job);
            const previous = stream.get("Prev") orelse break;
            offset = previous.unsigned() catch break;
        }
        prefetch.submit(jobs.items);
    }

    /// Queues the containers of the objects the cross-reference data points
    /// into for the helper thread (plain FlateDecode streams only).
    fn queueObjectStreams(self: *Source) !void {
        if (comptime !prefetch.supported) return;
        if (!prefetch.available()) return;
        const allocator = self.arena.allocator();
        var containers: std.AutoHashMapUnmanaged(u32, void) = .empty;
        var iterator = self.entries.iterator();
        while (iterator.next()) |entry| {
            const compressed = entry.value_ptr.compressed orelse continue;
            if (!entry.value_ptr.active or self.object_streams.contains(compressed.container)) continue;
            try containers.put(allocator, compressed.container, {});
            if (containers.count() > 64) break;
        }
        if (containers.count() < 2) return;
        var jobs: std.ArrayList(*prefetch.Job) = .empty;
        var ids = containers.keyIterator();
        while (ids.next()) |id| {
            const container = self.entries.get(id.*) orelse continue;
            if (!container.active or container.compressed != null or container.generation != 0) continue;
            const stream = self.resolve(.{ .id = id.* }, 1) catch |failure| switch (failure) {
                error.OutOfMemory => return failure,
                else => continue,
            };
            if (stream != .stream) continue;
            const filter = stream.get("Filter") orelse continue;
            if (filter != .name or !std.mem.eql(u8, filter.name, "FlateDecode")) continue;
            if (stream.get("DecodeParms")) |parameters| if (parameters != .null) continue;
            const input = stream.stream.data;
            if (input.len < 2 or input.len > 512 * 1024) continue;
            // Room for typical object stream compression; more fails the
            // job and the reader inflates it.
            const size = @max(input.len * 8, 8192);
            const buffer = (allocator.rawAlloc(size, .@"16", @returnAddress()) orelse return error.OutOfMemory)[0..size];
            const job = try allocator.create(prefetch.Job);
            job.* = .{ .input = input, .buffer = buffer, .limit = filters.max_decoded_size };
            try self.prefetched.put(allocator, id.*, job);
            try jobs.append(allocator, job);
        }
        prefetch.submit(jobs.items);
    }

    pub fn deinit(self: *Source, allocator: Allocator) void {
        self.holders -= 1;
        if (self.holders != 0) return;
        if (comptime prefetch.supported) {
            var jobs = self.prefetched.valueIterator();
            while (jobs.next()) |job| prefetch.cancel(job.*);
            var xref_jobs = self.prefetched_xref.valueIterator();
            while (xref_jobs.next()) |queued| prefetch.cancel(queued.job);
        }
        if (self.huge_input) |buffer| buffer.deinit();
        self.arena.deinit();
        allocator.destroy(self);
    }

    fn copyInput(self: *Source, input: []const u8) ![]const u8 {
        if (@import("huge_pages.zig").alloc(input.len)) |buffer| {
            @memcpy(buffer.bytes, input);
            self.huge_input = buffer;
            return buffer.bytes;
        }
        if (input.len == 0) return &.{};
        // rawAlloc: safe builds would first fill the block with 0xAA.
        const copy = (self.arena.allocator().rawAlloc(input.len, .of(u8), @returnAddress()) orelse return error.OutOfMemory)[0..input.len];
        @memcpy(copy, input);
        return copy;
    }

    fn readXref(self: *Source, offset: usize) !Object {
        if (offset >= self.data.len) return error.InvalidXrefOffset;
        const allocator = self.arena.allocator();
        var parser = Parser{ .allocator = allocator, .data = self.data, .position = offset, .string_formats = &self.string_formats, .borrow = true };
        if (!parser.keyword("xref")) return self.readXrefStream(offset, false);
        while (!parser.keyword("trailer")) {
            const first = try parser.readUnsigned(u32);
            const count = try parser.readUnsigned(u32);
            if (count > self.data.len or @as(u64, first) + count > @as(u64, std.math.maxInt(u32)) + 1) return error.InvalidXrefSubsection;
            try self.entries.ensureUnusedCapacity(allocator, @intCast(@min(count, self.data.len / 20 + 1)));
            const dense = count > 0 and try self.entries.reserveDense(allocator, first + (count - 1));
            parser.skip();
            for (0..count) |index| {
                // Fast path for the standard fixed-width row "oooooooooo ggggg n".
                if (fixedXrefRow(self.data, parser.position)) |row| {
                    parser.position += 18;
                    parser.skip();
                    const id: u32 = first + @as(u32, @intCast(index));
                    const slot = if (dense) self.entries.getOrPutDense(id) else try self.entries.getOrPut(allocator, id);
                    if (!slot.found_existing) slot.value_ptr.* = .{ .offset = row.offset, .generation = row.generation, .active = row.active, .revision = self.revision };
                    continue;
                }
                const object_offset = try parser.readUnsigned(usize);
                const generation = try parser.readUnsigned(u16);
                const flag = try parser.token();
                if (!std.mem.eql(u8, flag, "n") and !std.mem.eql(u8, flag, "f")) return error.InvalidXrefEntry;
                const id: u32 = first + @as(u32, @intCast(index));
                if (!self.entries.contains(id)) try self.entries.put(allocator, id, .{
                    .offset = object_offset,
                    .generation = generation,
                    .active = flag[0] == 'n',
                    .revision = self.revision,
                });
            }
        }
        const trailer = try parser.value(0);
        if (trailer != .dictionary) return error.InvalidTrailer;
        return trailer;
    }

    fn decoded(self: *Source, stream: Object) ![]const u8 {
        const data = try filters.decodeWith(self.arena.allocator(), self.arena.child_allocator, try filters.resolve(self.arena.allocator(), stream, self));
        if (data.len > 256 * 1024 * 1024 - self.decoded_bytes) return error.DecodedStreamTooLarge;
        self.decoded_bytes += data.len;
        return data;
    }

    const XrefRow = struct { offset: usize, generation: u16, active: bool };

    fn fixedXrefRow(data: []const u8, at: usize) ?XrefRow {
        if (data.len - at < 19) return null;
        const row = data[at..][0..19];
        if (row[10] != ' ' or row[16] != ' ' or (row[17] != 'n' and row[17] != 'f') or !objects.delimiter(row[18])) return null;
        var offset: usize = 0;
        for (row[0..10]) |byte| {
            if (byte < '0' or byte > '9') return null;
            offset = offset * 10 + (byte - '0');
        }
        var generation: u32 = 0;
        for (row[11..16]) |byte| {
            if (byte < '0' or byte > '9') return null;
            generation = generation * 10 + (byte - '0');
        }
        if (generation > std.math.maxInt(u16)) return null;
        return .{ .offset = offset, .generation = @intCast(generation), .active = row[17] == 'n' };
    }

    fn readXrefStream(self: *Source, offset: usize, override: bool) !Object {
        if (offset >= self.data.len) return error.InvalidXrefOffset;
        const allocator = self.arena.allocator();
        var header = Parser{ .allocator = allocator, .data = self.data, .position = offset, .string_formats = &self.string_formats, .borrow = true };
        const reference = Ref{ .id = try header.readUnsigned(u32), .generation = try header.readUnsigned(u16) };
        const queued = if (comptime prefetch.supported) self.prefetched_xref.get(offset) else null;
        const stream = if (queued) |item| item.stream else try self.readObjectAt(offset, reference, 0, null);
        if (stream != .stream) return error.InvalidXrefStream;
        try self.structural.put(allocator, reference.id, {});
        const kind = stream.get("Type") orelse return error.InvalidXrefStream;
        if (kind != .name or !std.mem.eql(u8, kind.name, "XRef")) return error.InvalidXrefStream;
        if (!self.ignore_encryption) if (stream.get("Encrypt")) |encryption| if (encryption != .null) return error.EncryptedPdf;
        const widths = stream.get("W") orelse return error.InvalidXrefStream;
        if (widths != .array or widths.array.len != 3) return error.InvalidXrefStream;
        var sizes: [3]usize = undefined;
        for (widths.array, &sizes) |width, *size| {
            size.* = try width.unsigned();
            if (size.* > 8) return error.InvalidXrefStream;
        }
        const row_size = sizes[0] + sizes[1] + sizes[2];
        if (row_size == 0) return error.InvalidXrefStream;
        const total_size = try (stream.get("Size") orelse return error.InvalidXrefStream).unsigned();
        if (total_size > @as(u64, std.math.maxInt(u32)) + 1) return error.InvalidXrefStream;
        const default_index = [_]Object{ .{ .integer = 0 }, .{ .integer = @intCast(total_size) } };
        const sections = stream.get("Index") orelse Object{ .array = @constCast(&default_index) };
        if (sections != .array or sections.array.len % 2 != 0) return error.InvalidXrefStream;
        const data = if (queued) |item| if (prefetch.take(item.job)) |inflated| blk: {
            const parameters = stream.get("DecodeParms") orelse Object.null;
            const unpredicted = try filters.unpredict(allocator, inflated, parameters);
            if (unpredicted.len > 256 * 1024 * 1024 - self.decoded_bytes) return error.DecodedStreamTooLarge;
            self.decoded_bytes += unpredicted.len;
            break :blk unpredicted;
        } else try self.decoded(stream) else try self.decoded(stream);
        // Every object takes some bytes of the file, so a declared size far
        // beyond its length is not believed.
        try self.entries.reserveExact(allocator, @intCast(total_size), self.data.len / 4 + 4096);
        var position: usize = 0;
        var section: usize = 0;
        while (section < sections.array.len) : (section += 2) {
            const first = try sections.array[section].unsigned();
            const count = try sections.array[section + 1].unsigned();
            if (first > total_size or count > total_size - first or count > (data.len - position) / row_size) return error.InvalidXrefStream;
            // Within the reserved array already: no growing.
            if (count > 0 and first + count > self.entries.dense.len) try self.entries.ensureUnusedCapacity(allocator, @intCast(@min(count, std.math.maxInt(u32))));
            const dense = count > 0 and try self.entries.reserveDense(allocator, @intCast(first + count - 1));
            for (0..count) |index| {
                const row = data[position..][0..row_size];
                position += row_size;
                const fields = [3]u64{
                    if (sizes[0] == 0) 1 else xrefField(row[0..sizes[0]]),
                    xrefField(row[sizes[0]..][0..sizes[1]]),
                    xrefField(row[sizes[0] + sizes[1] ..][0..sizes[2]]),
                };
                var entry = Indirect{ .offset = 0, .generation = 0, .active = fields[0] != 0, .revision = self.revision };
                switch (fields[0]) {
                    0, 1 => {
                        entry.offset = std.math.cast(usize, fields[1]) orelse return error.InvalidXrefStream;
                        entry.generation = std.math.cast(u16, fields[2]) orelse return error.InvalidXrefStream;
                    },
                    2 => entry.compressed = .{
                        .container = std.math.cast(u32, fields[1]) orelse return error.InvalidXrefStream,
                        .index = std.math.cast(u32, fields[2]) orelse return error.InvalidXrefStream,
                    },
                    else => return error.InvalidXrefEntry,
                }
                const id: u32 = @intCast(first + index);
                const slot = if (dense) self.entries.getOrPutDense(id) else try self.entries.getOrPut(allocator, id);
                if (!slot.found_existing or (override and slot.value_ptr.revision == self.revision)) slot.value_ptr.* = entry;
            }
        }
        if (position != data.len) return error.InvalidXrefStream;
        return omit(allocator, .{ .dictionary = stream.stream.dictionary }, &.{ "Type", "W", "Index", "Length", "Filter", "DecodeParms" });
    }

    /// A big-endian cross-reference stream field of up to 8 bytes.
    inline fn xrefField(bytes: []const u8) u64 {
        return switch (bytes.len) {
            0 => 0,
            1 => bytes[0],
            2 => std.mem.readInt(u16, bytes[0..2], .big),
            3 => std.mem.readInt(u24, bytes[0..3], .big),
            4 => std.mem.readInt(u32, bytes[0..4], .big),
            else => blk: {
                var value: u64 = 0;
                for (bytes) |byte| value = (value << 8) | byte;
                break :blk value;
            },
        };
    }

    /// Container `id` as inflated by the helper thread, if it was.
    fn takePrefetched(self: *Source, id: u32) ?[]const u8 {
        if (comptime !prefetch.supported) return null;
        return prefetch.take(self.prefetched.get(id) orelse return null);
    }

    fn objectStream(self: *Source, id: u32, depth: usize) anyerror!ObjectStream {
        if (self.object_streams.get(id)) |cached| return cached;
        const container = self.entries.get(id) orelse return error.MissingPdfObject;
        if (!container.active or container.compressed != null or container.generation != 0) return error.InvalidObjectStream;
        const stream = try self.resolve(.{ .id = id }, depth + 1);
        if (stream != .stream) return error.InvalidObjectStream;
        const kind = stream.get("Type") orelse return error.InvalidObjectStream;
        if (kind != .name or !std.mem.eql(u8, kind.name, "ObjStm")) return error.InvalidObjectStream;
        const count = try (stream.get("N") orelse return error.InvalidObjectStream).unsigned();
        const first = try (stream.get("First") orelse return error.InvalidObjectStream).unsigned();
        const data = if (self.takePrefetched(id)) |inflated| blk: {
            if (inflated.len > 256 * 1024 * 1024 - self.decoded_bytes) return error.DecodedStreamTooLarge;
            self.decoded_bytes += inflated.len;
            break :blk inflated;
        } else try self.decoded(stream);
        if (first > data.len or count > first / 3) return error.InvalidObjectStream;
        const allocator = self.arena.allocator();
        const ids = try allocator.alloc(u32, count);
        const offsets = try allocator.alloc(usize, count);
        var header = Parser{ .allocator = allocator, .data = data[0..first] };
        var seen: std.AutoHashMapUnmanaged(u32, void) = .empty;
        for (ids, offsets, 0..) |*object_id, *offset, index| {
            object_id.* = try header.readUnsigned(u32);
            offset.* = try header.readUnsigned(usize);
            if (object_id.* == 0 or seen.contains(object_id.*) or offset.* >= data.len - first or (index > 0 and offset.* <= offsets[index - 1])) return error.InvalidObjectStream;
            try seen.put(allocator, object_id.*, {});
        }
        header.skip();
        if (header.position != first) return error.InvalidObjectStream;
        const result = ObjectStream{ .data = data, .ids = ids, .offsets = offsets, .first = first };
        try self.object_streams.put(allocator, id, result);
        return result;
    }

    pub fn resolve(self: *Source, reference: Ref, depth: usize) anyerror!Object {
        return (try self.resolveSummarized(reference, depth)).value;
    }

    pub const Summarized = struct { value: Object, summary: objects.Summary = .unknown };

    /// `resolve`, and what the value contains (see objects.Summary).
    pub fn resolveSummarized(self: *Source, reference: Ref, depth: usize) anyerror!Summarized {
        if (depth >= 128) return error.ObjectNestingTooDeep;
        const entry = self.entries.getPtr(reference.id) orelse return if (self.lenient) .{ .value = .null } else error.MissingPdfObject;
        if (!entry.active or entry.generation != reference.generation) return if (self.lenient) .{ .value = .null } else error.MissingPdfObject;
        if (entry.value) |value| return .{ .value = value, .summary = entry.summary };
        if (entry.loading) return error.CyclicStreamLength;
        entry.loading = true;
        defer entry.loading = false;
        if (entry.compressed) |compressed| {
            const container = self.objectStream(compressed.container, depth + 1) catch |failure| {
                // Encrypted object streams (loaded with ignore_encryption)
                // cannot be decoded; their objects read as null.
                if (self.ignore_encryption and failure != error.OutOfMemory and self.trailer.get("Encrypt") != null) return .{ .value = .null };
                return failure;
            };
            const index = compressed.index;
            if (index >= container.ids.len or container.ids[index] != reference.id) return error.InvalidObjectStreamIndex;
            const start = container.first + container.offsets[index];
            const end = if (index + 1 < container.ids.len) container.first + container.offsets[index + 1] else container.data.len;
            var spans: std.ArrayList(objects.ReferenceSpan) = .empty;
            var parser = Parser{ .allocator = self.arena.allocator(), .data = container.data[start..end], .string_formats = &self.string_formats, .borrow = true, .references = if (self.record_templates) &spans else null };
            parser.skip();
            const value_start = parser.position;
            const value = try parser.value(0);
            const value_end = parser.position;
            parser.skip();
            if (parser.position != parser.data.len) return error.InvalidObjectStream;
            if (self.record_templates) try self.keepTemplate(reference.id, parser.data[value_start..value_end], value_start, false, &parser, &spans, null, 0);
            entry.value = value;
            entry.summary = parser.summary();
            return .{ .value = value, .summary = entry.summary };
        }
        var summary: objects.Summary = .unknown;
        const value = self.readObjectAt(entry.offset, reference, depth, &summary) catch |failure| switch (failure) {
            error.OutOfMemory, error.ObjectNestingTooDeep, error.CyclicStreamLength => return failure,
            // Objects are parsed lazily, so damage the strict reader rejects
            // (missing endobj, wrong /Length) is handled like recovery does.
            else => blk: {
                summary = .unknown;
                const recovered = self.readObjectLenient(entry.offset) catch return failure;
                if (recovered.reference.id != reference.id or recovered.reference.generation != reference.generation) return failure;
                break :blk recovered.value;
            },
        };
        entry.value = value;
        entry.summary = summary;
        return .{ .value = value, .summary = summary };
    }

    fn readObjectAt(self: *Source, offset: usize, reference: Ref, depth: usize, summary: ?*objects.Summary) anyerror!Object {
        if (offset >= self.data.len) return error.InvalidObjectOffset;
        var spans: std.ArrayList(objects.ReferenceSpan) = .empty;
        var parser = Parser{ .allocator = self.arena.allocator(), .data = self.data, .position = offset, .string_formats = &self.string_formats, .borrow = true };
        if (objects.plainObjectHeaderEnd(self.data, offset, reference.id, reference.generation)) |end| {
            parser.position = end;
        } else {
            const id = try parser.readUnsigned(u32);
            const generation = try parser.readUnsigned(u16);
            if (id != reference.id or generation != reference.generation or !parser.keyword("obj")) return error.InvalidObjectHeader;
        }
        parser.skip();
        const value_start = parser.position;
        if (self.record_templates) parser.references = &spans;
        var value = try parser.value(0);
        const parsed = parser.summary();
        parser.references = null;
        var value_end = parser.position;
        var direct_length = true;
        if (value == .dictionary and parser.keyword("stream")) {
            while (parser.position < self.data.len and (self.data[parser.position] == 32 or self.data[parser.position] == 9)) parser.position += 1;
            if (parser.position == self.data.len) return error.InvalidStream;
            if (self.data[parser.position] == 13) {
                parser.position += 1;
                if (parser.position < self.data.len and self.data[parser.position] == 10) parser.position += 1;
            } else if (self.data[parser.position] == 10) parser.position += 1 else return error.InvalidStream;
            var length = value.get("Length") orelse return error.MissingStreamLength;
            direct_length = length != .reference;
            var references: usize = depth;
            while (length == .reference) {
                references += 1;
                if (references >= 128) return error.ObjectNestingTooDeep;
                length = try self.resolve(length.reference, references);
            }
            const size = try length.unsigned();
            if (size > self.data.len - parser.position) return error.InvalidStreamLength;
            const bytes = self.data[parser.position..][0..size];
            parser.position += size;
            if (!parser.keyword("endstream")) return error.InvalidStreamLength;
            value_end = parser.position;
            const dictionary = value.dictionary;
            value = .{ .stream = .{ .dictionary = dictionary, .data = bytes } };
        }
        if (!parser.keyword("endobj")) return error.MissingEndObject;
        if (self.record_templates) {
            const text = self.data[value_start..value_end];
            if (direct_length) {
                try self.keepTemplate(reference.id, text, value_start, value == .stream, &parser, &spans, null, 0);
            } else if (lengthReferenceSpan(spans.items, value.stream.dictionary)) |span| {
                // Written with the data's length in place of the reference.
                try self.keepTemplate(reference.id, text, value_start, true, &parser, &spans, span, value.stream.data.len);
            }
        }
        if (summary) |out| out.* = parsed;
        return value;
    }

    const Recovered = struct { reference: Ref, value: Object, end: usize };

    /// Reads `N G obj ... [endobj]` tolerating a missing `endobj` and a wrong,
    /// indirect or missing stream `/Length` (the data then ends before the
    /// next `endstream`).
    fn readObjectLenient(self: *Source, offset: usize) !Recovered {
        const data = self.data;
        var parser = Parser{ .allocator = self.arena.allocator(), .data = data, .position = offset, .string_formats = &self.string_formats, .borrow = true };
        const reference = Ref{ .id = try parser.readUnsigned(u32), .generation = try parser.readUnsigned(u16) };
        if (!parser.keyword("obj")) return error.InvalidObjectHeader;
        var value = try parser.value(0);
        if (value == .dictionary and parser.keyword("stream")) {
            while (parser.position < data.len and (data[parser.position] == 32 or data[parser.position] == 9)) parser.position += 1;
            if (parser.position < data.len and data[parser.position] == 13) parser.position += 1;
            if (parser.position < data.len and data[parser.position] == 10) parser.position += 1;
            const start = parser.position;
            var end: ?usize = null;
            if (value.get("Length")) |length| {
                if (length.unsigned()) |size| {
                    if (size <= data.len - start) {
                        var probe = Parser{ .allocator = parser.allocator, .data = data, .position = start + size };
                        if (probe.keyword("endstream")) {
                            end = start + size;
                            parser.position = probe.position;
                        }
                    }
                } else |_| {}
            }
            if (end == null) {
                const found = std.mem.indexOfPos(u8, data, start, "endstream") orelse return error.InvalidStreamLength;
                var stop = found;
                if (stop > start and data[stop - 1] == 10) stop -= 1;
                if (stop > start and data[stop - 1] == 13) stop -= 1;
                end = stop;
                parser.position = found + "endstream".len;
            }
            const dictionary = value.dictionary;
            value = .{ .stream = .{ .dictionary = dictionary, .data = data[start..end.?] } };
        }
        _ = parser.keyword("endobj");
        return .{ .reference = reference, .value = value, .end = parser.position };
    }

    const Located = struct { position: usize, value: Object };

    fn lessLocated(_: void, first: Located, second: Located) bool {
        return first.position < second.position;
    }

    fn recover(allocator: Allocator, input: []const u8, options: LoadOptions) !*Source {
        const source = try allocator.create(Source);
        source.* = .{ .arena = .init(allocator), .lenient = true, .ignore_encryption = options.ignore_encryption };
        errdefer source.deinit(allocator);
        const owned = source.arena.allocator();
        source.data = if (options.borrow_input) input else try source.copyInput(input);
        const data = source.data;
        const header = std.mem.indexOf(u8, data, "%PDF-") orelse return error.InvalidPdfHeader;
        source.header_version = try @import("document_format.zig").readVersion(data[header..]);
        var trailers: std.ArrayList(Located) = .empty;
        var object_streams: std.ArrayList(Located) = .empty;
        var catalog: ?Ref = null;
        var consumed: usize = header;
        var search: usize = header;
        while (std.mem.indexOfPos(u8, data, search, "obj")) |keyword_at| {
            search = keyword_at + 3;
            if (search < data.len and !objects.delimiter(data[search])) continue;
            const start = objectHeaderStart(data, keyword_at) orelse continue;
            if (start < consumed) continue;
            const found = source.readObjectLenient(start) catch continue;
            try source.entries.put(owned, found.reference.id, .{ .offset = start, .generation = found.reference.generation, .active = true, .value = found.value });
            const kind = found.value.get("Type");
            if (kind != null and kind.? == .name) {
                if (found.value == .stream and std.mem.eql(u8, kind.?.name, "XRef")) {
                    try trailers.append(owned, .{ .position = start, .value = try omit(owned, .{ .dictionary = found.value.stream.dictionary }, &.{ "Type", "W", "Index", "Length", "Filter", "DecodeParms" }) });
                } else if (found.value == .stream and std.mem.eql(u8, kind.?.name, "ObjStm") and found.reference.generation == 0) {
                    try object_streams.append(owned, .{ .position = start, .value = .{ .integer = found.reference.id } });
                } else if (found.value == .dictionary and std.mem.eql(u8, kind.?.name, "Catalog")) catalog = found.reference;
            }
            consumed = found.end;
            search = found.end;
        }
        search = header;
        while (std.mem.indexOfPos(u8, data, search, "trailer")) |at| {
            search = at + "trailer".len;
            var parser = Parser{ .allocator = owned, .data = data, .position = search, .string_formats = &source.string_formats, .borrow = true };
            const value = parser.value(0) catch continue;
            if (value == .dictionary) try trailers.append(owned, .{ .position = at, .value = value });
        }
        for (object_streams.items) |container| {
            const id: u32 = @intCast(container.value.integer);
            const stream = source.objectStream(id, 0) catch continue;
            for (stream.ids, 0..) |object_id, index| {
                if (source.entries.get(object_id)) |existing| {
                    if (existing.compressed == null and existing.offset > container.position) continue;
                }
                try source.entries.put(owned, object_id, .{ .offset = container.position, .generation = 0, .active = true, .compressed = .{ .container = id, .index = @intCast(index) } });
            }
        }
        var iterator = source.entries.iterator();
        while (iterator.next()) |entry| {
            if (!entry.value_ptr.active or entry.value_ptr.value != null) continue;
            const value = source.resolve(.{ .id = entry.key_ptr.*, .generation = entry.value_ptr.generation }, 0) catch {
                entry.value_ptr.active = false;
                continue;
            };
            entry.value_ptr.value = value;
            if (value == .dictionary) if (value.get("Type")) |kind| if (kind == .name and std.mem.eql(u8, kind.name, "Catalog")) {
                catalog = .{ .id = entry.key_ptr.*, .generation = entry.value_ptr.generation };
            };
        }
        std.mem.sort(Located, trailers.items, {}, lessLocated);
        source.trailer = .{ .dictionary = &.{} };
        for (trailers.items) |trailer| {
            for (trailer.value.dictionary) |entry| source.trailer = try put(owned, source.trailer, entry.key, entry.value);
        }
        source.trailer = try omit(owned, source.trailer, &.{ "Prev", "XRefStm" });
        if (!source.ignore_encryption) if (source.trailer.get("Encrypt")) |encryption| if (try source.dereference(encryption) != .null) return error.EncryptedPdf;
        const root = if (source.trailer.get("Root")) |value| try source.dereference(value) else Object.null;
        if (root != .dictionary) {
            const reference = catalog orelse return error.MissingCatalog;
            source.trailer = try put(owned, source.trailer, "Root", .{ .reference = reference });
        }
        try source.finishIndex(false);
        try source.repairRoot();
        return source;
    }

    fn finishIndex(self: *Source, validate: bool) !void {
        const allocator = self.arena.allocator();
        var broken: std.AutoHashMapUnmanaged(u32, void) = .empty;
        var iterator = self.entries.iterator();
        while (iterator.next()) |entry| {
            const id = entry.key_ptr.*;
            self.max_id = @max(self.max_id, id);
            if (!entry.value_ptr.active) continue;
            if (entry.value_ptr.compressed) |compressed| {
                try self.structural.put(allocator, compressed.container, {});
            } else if (validate and !headerMatches(self.data, entry.value_ptr.offset, id, entry.value_ptr.generation)) try broken.put(allocator, id, {});
        }
        if (broken.count() == 0) return;
        // Many wrong rows (e.g. shifted offsets): rebuild everything by scanning.
        if (broken.count() * 16 > self.entries.count()) return error.InvalidObjectHeader;
        try self.relocate(&broken);
    }

    /// A few cross-reference rows do not point at their object (often rows
    /// with offset 0 for objects that were never written). Look those
    /// objects up by their headers, as a sequential parser would find them
    /// (the last definition wins); rows whose object is not in the file are
    /// dropped and references to them read as null.
    fn relocate(self: *Source, broken: *std.AutoHashMapUnmanaged(u32, void)) !void {
        const data = self.data;
        var finder = ByteFinder{ .data = data, .byte = 'j' };
        while (finder.next()) |j| {
            const search = j + 1;
            if (j < 2 or data[j - 1] != 'b' or data[j - 2] != 'o') continue;
            const keyword_at = j - 2;
            if (search < data.len and !objects.delimiter(data[search])) continue;
            const start = objectHeaderStart(data, keyword_at) orelse continue;
            var parser = Parser{ .allocator = undefined, .data = data, .position = start };
            const id = parser.readUnsigned(u32) catch continue;
            const generation = parser.readUnsigned(u16) catch continue;
            if (!broken.contains(id)) continue;
            const entry = self.entries.getPtr(id).?;
            if (entry.generation == generation) entry.offset = start;
        }
        var ids = broken.keyIterator();
        while (ids.next()) |id| {
            const entry = self.entries.getPtr(id.*).?;
            if (!headerMatches(data, entry.offset, id.*, entry.generation)) entry.active = false;
        }
        self.lenient = true;
    }

    fn headerMatches(data: []const u8, offset: usize, id: u32, generation: u16) bool {
        if (offset >= data.len) return false;
        if (objects.plainObjectHeaderEnd(data, offset, id, generation) != null) return true;
        var parser = Parser{ .allocator = undefined, .data = data, .position = offset };
        const found_id = parser.readUnsigned(u32) catch return false;
        const found_generation = parser.readUnsigned(u16) catch return false;
        return found_id == id and found_generation == generation and parser.keyword("obj");
    }

    pub const Raw = struct {
        text: []const u8,
        stream: bool,
        /// An indirect /Length (`text[span[0]..span[1]]`), written as the
        /// direct `length`: readers such as pdf-lib's cannot resolve
        /// indirect lengths while parsing.
        length_span: ?[2]usize = null,
        length: usize = 0,

        pub fn write(self: Raw, writer: *std.Io.Writer) !void {
            const span = self.length_span orelse return objects.writeBulk(writer, self.text);
            try writer.writeAll(self.text[0..span[0]]);
            try objects.writeInteger(writer, @intCast(self.length));
            try objects.writeBulk(writer, self.text[span[1]..]);
        }
    };

    /// The original text of an unmodified object (its value, plus stream
    /// data through `endstream`), or null when it must be re-serialized
    /// (unreadable text or a stream /Length that does not match the data).
    pub fn rawText(self: *Source, id: u32) !?Raw {
        const entry = self.entries.getPtr(id) orelse return null;
        if (!entry.active) return null;
        if (entry.compressed) |compressed| {
            const container = self.objectStream(compressed.container, 0) catch return null;
            const index = compressed.index;
            if (index >= container.ids.len or container.ids[index] != id) return null;
            const start = container.first + container.offsets[index];
            const end = if (index + 1 < container.ids.len) container.first + container.offsets[index + 1] else container.data.len;
            return .{ .text = std.mem.trim(u8, container.data[start..end], &.{ 0, 9, 10, 12, 13, 32 }), .stream = false };
        }
        const data = self.data;
        var parser = Parser{ .allocator = self.arena.allocator(), .data = data, .position = entry.offset };
        if (objects.plainObjectHeaderEnd(data, entry.offset, id, entry.generation)) |end| {
            parser.position = end;
        } else {
            const found_id = parser.readUnsigned(u32) catch return null;
            const found_generation = parser.readUnsigned(u16) catch return null;
            if (found_id != id or found_generation != entry.generation or !parser.keyword("obj")) return null;
        }
        parser.skip();
        const start = parser.position;
        if (try self.plainValueEnd(entry.offset, start)) |end| return .{ .text = data[start..end], .stream = false };
        var length_text: ?[]const u8 = null;
        if (objects.scanStreamDictionary(data, start)) |scanned| {
            parser.position = scanned.end;
            length_text = scanned.length;
        } else parser.skipValue(0, &length_text) catch return null;
        const value_end = parser.position;
        if (!parser.keyword("stream")) return .{ .text = data[start..value_end], .stream = false };
        const length_bytes = length_text orelse return null;
        var length_parser = Parser{ .allocator = self.arena.allocator(), .data = length_bytes, .borrow = true };
        const length_value = objects.plainLengthValue(length_bytes) orelse (length_parser.value(0) catch return null);
        var length_span: ?[2]usize = null;
        const length = switch (length_value) {
            .reference => |reference| blk: {
                if (reference.id == id) return null;
                const resolved = self.resolve(reference, 0) catch return null;
                const at = @intFromPtr(length_bytes.ptr) - @intFromPtr(data.ptr) - start;
                length_span = .{ at, at + length_bytes.len };
                break :blk resolved.unsigned() catch return null;
            },
            else => length_value.unsigned() catch return null,
        };
        while (parser.position < data.len and (data[parser.position] == 32 or data[parser.position] == 9)) parser.position += 1;
        if (parser.position < data.len and data[parser.position] == 13) parser.position += 1;
        if (parser.position < data.len and data[parser.position] == 10) parser.position += 1;
        if (length > data.len - parser.position) return null;
        parser.position += length;
        if (!parser.keyword("endstream")) return null;
        return .{ .text = data[start..parser.position], .stream = true, .length_span = length_span, .length = length };
    }

    /// An object's original text with the places its references are
    /// written, so a copy can be written with other object numbers.
    pub const Template = struct {
        raw: Raw,
        /// In text order.
        references: []const objects.ReferenceSpan,
    };

    /// Object `reference`'s template, reading its text again when the object
    /// was parsed without one (its parsed value stays the one returned
    /// before). Null where the text cannot serve as one (see keepTemplate).
    pub fn templateOf(self: *Source, reference: Ref) !?*const Template {
        if (self.templates.get(reference.id)) |template| return template;
        const entry = self.entries.getPtr(reference.id) orelse return null;
        if (!entry.active or entry.generation != reference.generation or entry.loading) return null;
        const cached = entry.value;
        const cached_summary = entry.summary;
        const recording = self.record_templates;
        self.record_templates = true;
        entry.value = null;
        defer {
            self.record_templates = recording;
            if (cached) |value| if (self.entries.getPtr(reference.id)) |current| {
                current.value = value;
                current.summary = cached_summary;
            };
        }
        _ = self.resolve(reference, 0) catch |failure| switch (failure) {
            error.OutOfMemory => return failure,
            else => return null,
        };
        return self.templates.get(reference.id);
    }

    /// Records `text` (the object's value, through `endstream` for a
    /// stream) as object `id`'s template, unless its parse makes the text
    /// unusable as it is: a repeated dictionary key, or an indirect stream
    /// /Length.
    fn keepTemplate(self: *Source, id: u32, text: []const u8, text_start: usize, stream: bool, parser: *const Parser, spans: *std.ArrayList(objects.ReferenceSpan), length_span: ?[2]usize, length: usize) !void {
        if (parser.repeated_key) return;
        for (spans.items) |*span| {
            span.start -= text_start;
            span.end -= text_start;
        }
        const relative: ?[2]usize = if (length_span) |span| .{ span[0] - text_start, span[1] - text_start } else null;
        const result = try self.arena.allocator().create(Template);
        result.* = .{ .raw = .{ .text = text, .stream = stream, .length_span = relative, .length = length }, .references = spans.items };
        try self.templates.put(self.arena.allocator(), id, result);
    }

    /// Where a stream dictionary's indirect /Length is written: the one
    /// reference span naming its object (null when that object is named
    /// more than once, so the span could be another key's).
    fn lengthReferenceSpan(spans: []const objects.ReferenceSpan, dictionary: []const objects.Entry) ?[2]usize {
        const length = (Object{ .dictionary = @constCast(dictionary) }).get("Length") orelse return null;
        if (length != .reference) return null;
        var found: ?[2]usize = null;
        for (spans) |span| if (span.reference.id == length.reference.id and span.reference.generation == length.reference.generation) {
            if (found != null) return null;
            found = .{ span.start, span.end };
        };
        return found;
    }

    /// The end of a non-stream object's value (starting at `start`, the
    /// object at `offset`) without tokenizing it: its text runs up to the
    /// last `endobj` before the next object in the file. Null (the caller
    /// tokenizes) for streams, and whenever that stretch holds more than one
    /// `endobj` (an object the cross-reference data does not list, or an
    /// `endobj` inside a string or comment).
    fn plainValueEnd(self: *Source, offset: usize, start: usize) !?usize {
        const data = self.data;
        const offsets = self.object_offsets orelse try self.sortObjectOffsets();
        // The first offset greater than this object's.
        var low: usize = 0;
        var high: usize = offsets.len;
        while (low < high) {
            const middle = (low + high) / 2;
            if (offsets[middle] <= offset) low = middle + 1 else high = middle;
        }
        if (low == offsets.len) return null;
        const next = offsets[low];
        if (next <= start) return null;
        const region = data[start..next];
        const last = lastEndobj(region) orelse return null;
        if (start + last + 6 < data.len and !objects.delimiter(data[start + last + 6])) return null;
        var end = start + last;
        while (end > start and objects.whitespace(data[end - 1])) end -= 1;
        if (end == start) return null;
        if (std.mem.endsWith(u8, data[start..end], "endstream")) return null;
        // One pass over the value: no other `endobj`, and no `stream`
        // keyword (a stream whose data lacks `endstream`).
        if (containsWord(data[start..end], 'j', "endobj") or containsWord(data[start..end], 'm', "stream")) return null;
        return end;
    }

    /// Whether `word` (ending in `last`) occurs in `text`.
    fn containsWord(text: []const u8, comptime last: u8, comptime word: []const u8) bool {
        var from: usize = 0;
        while (std.mem.indexOfScalarPos(u8, text, from, last)) |at| {
            if (at + 1 >= word.len and std.mem.eql(u8, text[at + 1 - word.len ..][0..word.len], word)) return true;
            from = at + 1;
        }
        return false;
    }

    fn lastEndobj(region: []const u8) ?usize {
        var end = region.len;
        while (std.mem.lastIndexOfScalar(u8, region[0..end], 'j')) |j| {
            if (j >= 5 and std.mem.eql(u8, region[j - 5 ..][0..6], "endobj")) return j - 5;
            end = j;
        }
        return null;
    }

    fn sortObjectOffsets(self: *Source) ![]const usize {
        const allocator = self.arena.allocator();
        var offsets: std.ArrayList(usize) = .empty;
        try offsets.ensureTotalCapacity(allocator, self.entries.count() + 1);
        var iterator = self.entries.valueIterator();
        while (iterator.next()) |entry| if (entry.compressed == null and entry.offset < self.data.len) offsets.appendAssumeCapacity(entry.offset);
        // Where objects are no sparser than one per KiB on average, a bit
        // per byte of the file orders them in fewer steps than sorting
        // (duplicates fold: the lookups only need each offset once).
        if (self.data.len / 1024 <= offsets.items.len) {
            offsets.items.len = try sortByBitset(allocator, offsets.items, self.data.len);
        } else try radixSort(allocator, offsets.items);
        offsets.appendAssumeCapacity(self.data.len);
        self.object_offsets = offsets.items;
        return offsets.items;
    }

    /// Like pdf-lib's `maybeRecoverRoot`: when /Root does not name a catalog
    /// with a page tree, use the last `/Type /Catalog` dictionary that has one.
    fn repairRoot(self: *Source) !void {
        const current = try self.dereference(self.trailer.get("Root") orelse Object.null);
        if (current == .dictionary and current.get("Pages") != null) return;
        var best: ?Ref = null;
        var ids: std.ArrayList(Ref) = .empty;
        var collect = self.entries.iterator();
        while (collect.next()) |entry| if (entry.value_ptr.active) try ids.append(self.arena.allocator(), .{ .id = entry.key_ptr.*, .generation = entry.value_ptr.generation });
        for (ids.items) |reference| _ = self.resolve(reference, 0) catch {};
        var iterator = self.entries.iterator();
        while (iterator.next()) |entry| {
            const value = entry.value_ptr.value orelse continue;
            if (!entry.value_ptr.active or value != .dictionary or value.get("Pages") == null) continue;
            const kind = value.get("Type") orelse continue;
            if (kind != .name or !std.mem.eql(u8, kind.name, "Catalog")) continue;
            if (best == null or entry.key_ptr.* > best.?.id) best = .{ .id = entry.key_ptr.*, .generation = entry.value_ptr.generation };
        }
        if (best) |reference| self.trailer = try put(self.arena.allocator(), self.trailer, "Root", .{ .reference = reference });
    }

    pub fn dereference(self: *Source, value: Object) !Object {
        var current = value;
        var depth: usize = 0;
        while (current == .reference) : (depth += 1) current = try self.resolve(current.reference, depth);
        return current;
    }

    fn stringFormat(context: *const anyopaque, key: usize) ?objects.StringFormat {
        const self: *const Source = @ptrCast(@alignCast(context));
        return self.string_formats.own.get(key);
    }

    /// A snapshot layered over this source: objects are read (and parsed)
    /// from the source until replaced.
    pub fn snapshot(self: *Source, allocator: Allocator) !Snapshot {
        return .{ .allocator = allocator, .trailer = self.trailer, .base = self, .max_id = self.max_id, .string_formats = .{ .context = self, .lookup = stringFormat } };
    }
};

/// Start of `N G` before an `obj` keyword at `keyword_at`, if the bytes there
/// form an object header.
/// The positions of `byte` in `data`, in order, found 32 bytes at a time.
const ByteFinder = struct {
    data: []const u8,
    byte: u8,
    /// Start of the chunk `mask` covers.
    base: usize = 0,
    mask: u32 = 0,
    started: bool = false,

    fn next(self: *ByteFinder) ?usize {
        while (true) {
            if (self.mask != 0) {
                const at = self.base + @ctz(self.mask);
                self.mask &= self.mask - 1;
                return at;
            }
            if (self.started) self.base += 32 else self.started = true;
            if (self.base >= self.data.len) return null;
            const rest = self.data.len - self.base;
            if (rest >= 32) {
                const chunk: @Vector(32, u8) = self.data[self.base..][0..32].*;
                self.mask = @bitCast(chunk == @as(@Vector(32, u8), @splat(self.byte)));
            } else {
                self.mask = 0;
                for (self.data[self.base..], 0..) |value, index| {
                    if (value == self.byte) self.mask |= @as(u32, 1) << @intCast(index);
                }
            }
        }
    }
};

test "ByteFinder finds every occurrence" {
    var text: [100]u8 = @splat('a');
    const positions = [_]usize{ 0, 5, 31, 32, 63, 64, 70, 99 };
    for (positions) |position| text[position] = 'j';
    var finder = ByteFinder{ .data = &text, .byte = 'j' };
    for (positions) |position| try std.testing.expectEqual(position, finder.next().?);
    try std.testing.expect(finder.next() == null);
    var empty = ByteFinder{ .data = "", .byte = 'j' };
    try std.testing.expect(empty.next() == null);
}

/// pdf-lib's `throwOnInvalidObject`: scans the objects in file order, as
/// pdf-lib's parser does, and returns the offset of the first object whose
/// value does not parse ("N G obj" followed by something that is not a PDF
/// object). Stream lengths and missing `endobj` keywords are tolerated, as
/// pdf-lib tolerates them.
pub fn firstInvalidObject(allocator: Allocator, data: []const u8) !?usize {
    var source = Source{ .arena = .init(allocator), .data = data };
    defer source.arena.deinit();
    const header = std.mem.indexOf(u8, data, "%PDF-") orelse return error.InvalidPdfHeader;
    var consumed: usize = header;
    var search: usize = header;
    while (std.mem.indexOfPos(u8, data, search, "obj")) |keyword_at| {
        search = keyword_at + 3;
        if (search < data.len and !objects.delimiter(data[search])) continue;
        const start = objectHeaderStart(data, keyword_at) orelse continue;
        if (start < consumed) continue;
        const found = source.readObjectLenient(start) catch |failure| switch (failure) {
            error.OutOfMemory => return failure,
            else => return start,
        };
        consumed = found.end;
        search = found.end;
        // pdf-lib also parses the objects inside object streams here; one
        // it cannot decode or parse (e.g. encrypted) makes the stream invalid.
        if (found.value == .stream) if (found.value.get("Type")) |kind| if (kind == .name and std.mem.eql(u8, kind.name, "ObjStm")) {
            if (!(objectStreamParses(&source, found) catch |failure| return failure)) return start;
        };
    }
    return null;
}

/// pdf-lib's `capNumbers`: a copy of `data` in which every number greater
/// than JavaScript's Number.MAX_SAFE_INTEGER in an object's syntax (not in
/// stream data, strings or comments) reads 9007199254740991, or null when the
/// file has none. Replacements are padded with spaces to the original
/// length, so cross-reference offsets stay valid.
pub fn capLargeNumbers(allocator: Allocator, data: []const u8) !?[]u8 {
    var source = Source{ .arena = .init(allocator), .data = data };
    defer source.arena.deinit();
    const header = std.mem.indexOf(u8, data, "%PDF-") orelse return error.InvalidPdfHeader;
    var copy: ?[]u8 = null;
    errdefer if (copy) |bytes| allocator.free(bytes);
    var consumed: usize = header;
    var search: usize = header;
    while (std.mem.indexOfPos(u8, data, search, "obj")) |keyword_at| {
        search = keyword_at + 3;
        if (search < data.len and !objects.delimiter(data[search])) continue;
        const start = objectHeaderStart(data, keyword_at) orelse continue;
        if (start < consumed) continue;
        const found = source.readObjectLenient(start) catch |failure| switch (failure) {
            error.OutOfMemory => return failure,
            else => continue,
        };
        // Skip the "N G obj" header: its numbers are object numbers.
        const body = keyword_at + 3;
        if (found.value == .stream) {
            const stream_start = @intFromPtr(found.value.stream.data.ptr) - @intFromPtr(data.ptr);
            try capRange(allocator, data, &copy, body, stream_start);
            try capRange(allocator, data, &copy, stream_start + found.value.stream.data.len, found.end);
        } else try capRange(allocator, data, &copy, body, found.end);
        consumed = found.end;
        search = found.end;
    }
    return copy;
}

const max_safe_integer = "9007199254740991";

fn capRange(allocator: Allocator, data: []const u8, copy: *?[]u8, start: usize, end: usize) !void {
    var position = start;
    while (position < end) {
        const byte = data[position];
        switch (byte) {
            '%' => while (position < end and data[position] != 10 and data[position] != 13) : (position += 1) {},
            '(' => {
                var depth: usize = 0;
                while (position < end) : (position += 1) {
                    switch (data[position]) {
                        '\\' => position += 1,
                        '(' => depth += 1,
                        ')' => {
                            depth -= 1;
                            if (depth == 0) break;
                        },
                        else => {},
                    }
                }
                position += 1;
            },
            '<' => {
                if (position + 1 < end and data[position + 1] == '<') {
                    position += 2;
                } else {
                    while (position < end and data[position] != '>') position += 1;
                    position += 1;
                }
            },
            '/' => {
                position += 1;
                while (position < end and !objects.delimiter(data[position]) and !objects.whitespace(data[position])) position += 1;
            },
            '0'...'9', '+', '-', '.' => {
                const token_start = position;
                position += 1;
                while (position < end and (std.ascii.isDigit(data[position]) or data[position] == '.')) position += 1;
                const token = data[token_start..position];
                if (token[0] == '-') continue;
                const value = std.fmt.parseFloat(f64, token) catch continue;
                if (!(value > 9007199254740991.0) or token.len < max_safe_integer.len) continue;
                if (copy.* == null) copy.* = try allocator.dupe(u8, data);
                const target = copy.*.?[token_start..position];
                @memcpy(target[0..max_safe_integer.len], max_safe_integer);
                @memset(target[max_safe_integer.len..], ' ');
            },
            else => position += 1,
        }
    }
}

test "capLargeNumbers caps numbers in object syntax only, keeping offsets" {
    const input = "%PDF-1.4\n1 0 obj\n<< /A 99999999999999999999 /B [1 -99999999999999999999 9007199254740991] /C (123456789012345678901) /D 12345678901234567.5 >>\nendobj\n2 0 obj\n<< /Length 20 >>\nstream\n99999999999999999999\nendstream\nendobj\n";
    const capped = (try capLargeNumbers(std.testing.allocator, input)).?;
    defer std.testing.allocator.free(capped);
    const expected = "%PDF-1.4\n1 0 obj\n<< /A 9007199254740991     /B [1 -99999999999999999999 9007199254740991] /C (123456789012345678901) /D 9007199254740991    >>\nendobj\n2 0 obj\n<< /Length 20 >>\nstream\n99999999999999999999\nendstream\nendobj\n";
    try std.testing.expectEqualStrings(expected, capped);
    try std.testing.expectEqual(@as(?[]u8, null), try capLargeNumbers(std.testing.allocator, "%PDF-1.4\n1 0 obj\n<< /A 1 >>\nendobj\n"));
}

fn objectStreamParses(source: *Source, found: Source.Recovered) !bool {
    const owned = source.arena.allocator();
    try source.entries.put(owned, found.reference.id, .{ .offset = 0, .generation = found.reference.generation, .active = true, .value = found.value });
    const container = source.objectStream(found.reference.id, 0) catch |failure| return if (failure == error.OutOfMemory) failure else false;
    for (container.offsets, 0..) |offset, index| {
        const begin = container.first + offset;
        const end = if (index + 1 < container.ids.len) container.first + container.offsets[index + 1] else container.data.len;
        if (begin > end or end > container.data.len) return false;
        var parser = Parser{ .allocator = owned, .data = container.data[begin..end], .string_formats = &source.string_formats, .borrow = true };
        parser.skip();
        _ = parser.value(0) catch |failure| return if (failure == error.OutOfMemory) failure else false;
    }
    return true;
}

test "firstInvalidObject finds the object pdf-lib rejects" {
    const valid = "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n2 0 obj\n(text obj) endobj\n3 0 obj\n<< /Length 3 >>\nstream\n9 0 obj\nendstream\nendobj\n";
    try std.testing.expectEqual(@as(?usize, null), try firstInvalidObject(std.testing.allocator, valid));
    const invalid = "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n\n3 0 obj\n<<\n/Producer ## 0 R\n>>\nendobj\n";
    try std.testing.expectEqual(@as(?usize, 46), try firstInvalidObject(std.testing.allocator, invalid));
    try std.testing.expectError(error.InvalidPdfHeader, firstInvalidObject(std.testing.allocator, "no header"));
}

fn objectHeaderStart(data: []const u8, keyword_at: usize) ?usize {
    var position = keyword_at;
    const backOverWhitespace = struct {
        fn run(bytes: []const u8, at: *usize) bool {
            const before = at.*;
            while (at.* > 0 and objects.whitespace(bytes[at.* - 1])) at.* -= 1;
            return at.* != before;
        }
    }.run;
    const backOverDigits = struct {
        fn run(bytes: []const u8, at: *usize) bool {
            const before = at.*;
            while (at.* > 0 and before - at.* < 10 and std.ascii.isDigit(bytes[at.* - 1])) at.* -= 1;
            return at.* != before and (at.* == 0 or !std.ascii.isDigit(bytes[at.* - 1]));
        }
    }.run;
    if (!backOverWhitespace(data, &position) or !backOverDigits(data, &position)) return null;
    if (!backOverWhitespace(data, &position) or !backOverDigits(data, &position)) return null;
    if (position > 0 and !objects.delimiter(data[position - 1])) return null;
    return position;
}

test "recovery rebuilds objects, trailers and catalogs from damaged files" {
    const damaged =
        "junk%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\n" ++
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n" ++
        "3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R /MediaBox [0 0 10 10] >> endobj\n" ++
        "4 0 obj << /Length 99 >> stream\nq 1 0 obj Q\nendstream endobj\n" ++
        "trailer << /Root 9 0 R /Size 5 >>\nstartxref 12345\n%%EOF";
    const source = try Source.load(std.testing.allocator, damaged);
    defer source.deinit(std.testing.allocator);
    try std.testing.expect(source.lenient);
    try std.testing.expectEqual(@as(u32, 1), source.trailer.get("Root").?.reference.id);
    const contents = try source.resolve(.{ .id = 4 }, 0);
    try std.testing.expectEqualStrings("q 1 0 obj Q", contents.stream.data);
    try std.testing.expectEqual(Object.null, try source.resolve(.{ .id = 42 }, 0));
    try std.testing.expectEqualStrings("1", source.header_version.major);
    try std.testing.expectError(error.MissingStartXref, Source.load(std.testing.allocator, "%PDF-1.4\nnothing here"));
    try std.testing.expectEqual(@as(?usize, null), objectHeaderStart("x1 0 obj", 5));
    try std.testing.expectEqual(@as(?usize, 1), objectHeaderStart("\n12 0 obj", 6));
}

/// An object graph: `entries` holds objects added or replaced here; with a
/// `base` source, every other active source object (minus `removed`) is
/// part of the graph too, read and parsed only when looked up and copied
/// verbatim when saved.
/// Sorts byte offsets ascending: least-significant-digit radix sort, one
/// pass per byte the largest value needs.
/// Sorts `items`, each below `limit`, removing duplicates; returns how many
/// remain (at the front of `items`).
fn sortByBitset(allocator: Allocator, items: []usize, limit: usize) !usize {
    const words = try allocator.alloc(u64, limit / 64 + 1);
    defer allocator.free(words);
    @memset(words, 0);
    for (items) |item| words[item / 64] |= @as(u64, 1) << @intCast(item % 64);
    var count: usize = 0;
    for (words, 0..) |word, index| {
        var bits = word;
        while (bits != 0) : (bits &= bits - 1) {
            items[count] = index * 64 + @ctz(bits);
            count += 1;
        }
    }
    return count;
}

test "sortByBitset orders and folds duplicates" {
    var values = [_]usize{ 900, 3, 64, 63, 900, 0, 128, 129, 1000 };
    const count = try sortByBitset(std.testing.allocator, &values, 1001);
    try std.testing.expectEqualSlices(usize, &.{ 0, 3, 63, 64, 128, 129, 900, 1000 }, values[0..count]);
    var none: [0]usize = .{};
    try std.testing.expectEqual(@as(usize, 0), try sortByBitset(std.testing.allocator, &none, 0));
}

fn radixSort(allocator: Allocator, items: []usize) !void {
    if (items.len < 64) return std.mem.sortUnstable(usize, items, {}, std.sort.asc(usize));
    var max: usize = 0;
    for (items) |item| max = @max(max, item);
    const scratch = try allocator.alloc(usize, items.len);
    defer allocator.free(scratch);
    var source = items;
    var target = scratch;
    // usize's shift type (u6 on 64-bit targets, u5 on wasm32). Eleven-bit
    // digits: files under 4 MiB take two passes.
    const Shift = std.math.Log2Int(usize);
    const digit_bits = 11;
    var shift: Shift = 0;
    while (true) {
        var counts: [(1 << digit_bits) + 1]u32 = @splat(0);
        for (source) |item| counts[((item >> shift) & ((1 << digit_bits) - 1)) + 1] += 1;
        for (1..counts.len) |index| counts[index] += counts[index - 1];
        for (source) |item| {
            const slot = &counts[(item >> shift) & ((1 << digit_bits) - 1)];
            target[slot.*] = item;
            slot.* += 1;
        }
        std.mem.swap([]usize, &source, &target);
        if (@as(usize, shift) + digit_bits >= @bitSizeOf(usize) or max >> @intCast(@as(usize, shift) + digit_bits) == 0) break;
        shift += digit_bits;
    }
    if (source.ptr != items.ptr) @memcpy(items, source);
}

test "radixSort orders offsets" {
    var values: [500]usize = undefined;
    for (&values, 0..) |*value, index| value.* = (index * 2654435761) % 10_000_019;
    try radixSort(std.testing.allocator, &values);
    for (values[1..], values[0 .. values.len - 1]) |later, earlier| try std.testing.expect(earlier <= later);
    for (&values, 0..) |*value, index| value.* = std.math.maxInt(usize) - index *% 2654435761;
    try radixSort(std.testing.allocator, &values);
    for (values[1..], values[0 .. values.len - 1]) |later, earlier| try std.testing.expect(earlier <= later);
}

/// Sorts `items` by object number. Object numbers are nearly always dense,
/// so a counting sort (linear) replaces the comparison sort when the largest
/// number is within a few times the item count.
fn sortById(comptime T: type, allocator: Allocator, items: []T, comptime idOf: fn (T) u32) !void {
    const Order = struct {
        fn less(_: void, a: T, b: T) bool {
            return idOf(a) < idOf(b);
        }
    };
    var max: u32 = 0;
    for (items) |item| max = @max(max, idOf(item));
    if (items.len < 64 or max / 4 > items.len + 1024) return std.mem.sortUnstable(T, items, {}, Order.less);
    const counts = try allocator.alloc(u32, @as(usize, max) + 2);
    defer allocator.free(counts);
    @memset(counts, 0);
    for (items) |item| counts[@as(usize, idOf(item)) + 1] += 1;
    for (1..counts.len) |index| counts[index] += counts[index - 1];
    const sorted = try allocator.alloc(T, items.len);
    defer allocator.free(sorted);
    for (items) |item| {
        const slot = &counts[idOf(item)];
        sorted[slot.*] = item;
        slot.* += 1;
    }
    @memcpy(items, sorted);
}

test "sortById orders dense and sparse object numbers" {
    const allocator = std.testing.allocator;
    const id = struct {
        fn id(value: u32) u32 {
            return value;
        }
    }.id;
    var dense: [200]u32 = undefined;
    for (&dense, 0..) |*value, index| value.* = @intCast((index * 7919) % 200 + 1);
    try sortById(u32, allocator, &dense, id);
    for (dense, 1..) |value, expected| try std.testing.expectEqual(@as(u32, @intCast(expected)), value);
    var sparse: [100]u32 = undefined;
    for (&sparse, 0..) |*value, index| value.* = @intCast(((index * 7919) % 100) * 1_000_000);
    try sortById(u32, allocator, &sparse, id);
    for (sparse[1..], sparse[0 .. sparse.len - 1]) |later, earlier| try std.testing.expect(earlier < later);
}

pub const Snapshot = struct {
    allocator: Allocator,
    entries: IdMap(Entry) = .empty,
    removed: IdMap(void) = .empty,
    base: ?*Source = null,
    /// For a layer of changes (see `layer`): the graph read for objects not
    /// in `entries` or `removed`. It must not change while the layer is
    /// read through.
    under: ?*const Snapshot = null,
    max_id: u32 = 0,
    trailer: Object,
    string_formats: objects.StringFormats = .{},

    pub const Entry = struct {
        generation: u16,
        value: Object,
        /// Set for an unchanged copy of a source object: written as the
        /// source's text with the copy's references.
        copied: ?*const Copied = null,
    };

    pub const Copied = struct {
        template: *const Source.Template,
        /// The copy's references, one per template reference.
        references: []const Ref,

        fn write(self: *const Copied, writer: *std.Io.Writer) !void {
            const raw = self.template.raw;
            const text = raw.text;
            var at: usize = 0;
            for (self.template.references, self.references) |span, reference| {
                try writePiece(writer, raw, at, span.start);
                at = span.end;
                // An indirect stream /Length: the data's length instead.
                if (raw.length_span) |length| if (length[0] == span.start and length[1] == span.end) {
                    try objects.writeInteger(writer, @intCast(raw.length));
                    continue;
                };
                try objects.writeReference(writer, reference);
            }
            try writePiece(writer, raw, at, text.len);
        }

        /// `raw.text[from..to]`, with an indirect /Length written directly.
        fn writePiece(writer: *std.Io.Writer, raw: Source.Raw, from: usize, to: usize) !void {
            if (raw.length_span) |span| if (span[0] >= from and span[1] <= to) {
                try writer.writeAll(raw.text[from..span[0]]);
                try objects.writeInteger(writer, @intCast(raw.length));
                return objects.writeBulk(writer, raw.text[span[1]..to]);
            };
            try objects.writeBulk(writer, raw.text[from..to]);
        }
    };

    fn baseEntry(self: *const Snapshot, id: u32) ?Indirect {
        const base = self.base orelse return null;
        const entry = base.entries.get(id) orelse return null;
        if (!entry.active) return null;
        if (self.removed.count() != 0 and self.removed.contains(id)) return null;
        if (base.structural.count() != 0 and base.structural.contains(id)) return null;
        return entry;
    }

    /// An empty layer over `under`: changes made to it are its own entries,
    /// and reads fall through to `under`, so a few changes to a large graph
    /// do not copy it.
    pub fn layer(under: *const Snapshot, allocator: Allocator) Snapshot {
        return .{ .allocator = allocator, .under = under, .max_id = under.max_id, .trailer = under.trailer };
    }

    /// The layer's own number for `id`, when `under` has it: `removed`
    /// hides it.
    fn underGeneration(self: *const Snapshot, id: u32) ?u16 {
        const under = self.under orelse return null;
        if (self.removed.count() != 0 and self.removed.contains(id)) return null;
        return under.generationOf(id);
    }

    pub fn contains(self: *const Snapshot, id: u32) bool {
        if (self.under != null) return self.entries.contains(id) or self.underGeneration(id) != null;
        return self.entries.contains(id) or self.baseEntry(id) != null;
    }

    pub fn generationOf(self: *const Snapshot, id: u32) ?u16 {
        if (self.entries.get(id)) |entry| return entry.generation;
        if (self.under != null) return self.underGeneration(id);
        return if (self.baseEntry(id)) |entry| entry.generation else null;
    }

    pub fn get(self: *const Snapshot, id: u32) !?Entry {
        if (self.entries.get(id)) |entry| return entry;
        if (self.under) |under| {
            if (self.removed.count() != 0 and self.removed.contains(id)) return null;
            return under.get(id);
        }
        const entry = self.baseEntry(id) orelse return null;
        const value = try self.base.?.resolve(.{ .id = id, .generation = entry.generation }, 0);
        return .{ .generation = entry.generation, .value = value };
    }

    pub fn remove(self: *Snapshot, id: u32) !void {
        _ = self.entries.remove(id);
        if (self.under != null) {
            if (self.underGeneration(id) != null) try self.removed.put(self.allocator, id, {});
        } else if (self.baseEntry(id) != null) try self.removed.put(self.allocator, id, {});
    }

    pub fn clone(self: *const Snapshot, allocator: Allocator) !Snapshot {
        var result = self.*;
        result.allocator = allocator;
        result.entries = try self.entries.clone(allocator);
        result.removed = try self.removed.clone(allocator);
        return result;
    }

    /// Every object number in the graph, ascending.
    pub fn sortedIds(self: *const Snapshot, allocator: Allocator) ![]u32 {
        // A layer holds only its changes: it is merged, not enumerated.
        std.debug.assert(self.under == null);
        var ids: std.ArrayList(u32) = .empty;
        try ids.ensureTotalCapacity(allocator, self.entries.count() + if (self.base) |base| base.entries.count() else 0);
        var own = self.entries.keyIterator();
        while (own.next()) |id| ids.appendAssumeCapacity(id.*);
        if (self.base) |base| {
            // baseEntry's test, without looking each entry up again.
            const removals = self.removed.count() != 0;
            var iterator = base.entries.iterator();
            while (iterator.next()) |entry| {
                const id = entry.key_ptr.*;
                if (!entry.value_ptr.active or self.entries.contains(id)) continue;
                if (removals and self.removed.contains(id)) continue;
                if (base.structural.contains(id)) continue;
                ids.appendAssumeCapacity(id);
            }
        }
        try sortById(u32, allocator, ids.items, struct {
            fn id(value: u32) u32 {
                return value;
            }
        }.id);
        return ids.items;
    }

    const Body = union(enum) { raw: Source.Raw, value: Object, copied: *const Copied };

    /// What to write for `id`: original text when unmodified and readable.
    /// Null for a source object that cannot be read at all: it is dropped,
    /// as loading a damaged file through recovery drops it.
    fn body(self: *const Snapshot, id: u32) !?struct { generation: u16, body: Body } {
        if (self.entries.get(id)) |entry| return .{ .generation = entry.generation, .body = if (entry.copied) |copied| .{ .copied = copied } else .{ .value = entry.value } };
        const entry = self.baseEntry(id).?;
        if (try self.base.?.rawText(id)) |raw| return .{ .generation = entry.generation, .body = .{ .raw = raw } };
        const value = self.base.?.resolve(.{ .id = id, .generation = entry.generation }, 0) catch |failure| switch (failure) {
            error.OutOfMemory => return failure,
            else => return null,
        };
        return .{ .generation = entry.generation, .body = .{ .value = value } };
    }

    fn writeBody(self: *const Snapshot, writer: *std.Io.Writer, item: Body) !void {
        switch (item) {
            .raw => |raw| try raw.write(writer),
            .value => |value| try value.writeWithStringFormats(writer, &self.string_formats),
            .copied => |copied| try copied.write(writer),
        }
    }

    pub fn dereference(self: *const Snapshot, value: Object) !Object {
        var current = value;
        var depth: usize = 0;
        while (current == .reference) : (depth += 1) {
            if (depth >= 128) return error.ObjectNestingTooDeep;
            const entry = (try self.get(current.reference.id)) orelse return error.MissingPdfObject;
            if (entry.generation != current.reference.generation) return error.MissingPdfObject;
            current = entry.value;
        }
        return current;
    }

    /// `dereference(value) == .stream`, without parsing an unmodified source
    /// stream's dictionary when its text already reads as a valid stream.
    pub fn isStream(self: *const Snapshot, value: Object) !bool {
        if (self.under) |under| if (value == .reference and !self.entries.contains(value.reference.id) and !self.removed.contains(value.reference.id)) return under.isStream(value);
        if (value == .reference and !self.entries.contains(value.reference.id)) {
            if (self.baseEntry(value.reference.id)) |entry| if (entry.generation == value.reference.generation and entry.compressed == null and entry.value == null) {
                if (try self.base.?.rawText(value.reference.id)) |raw| if (raw.stream) return true;
            };
        }
        return (try self.dereference(value)) == .stream;
    }

    /// `replace`, recording that the value is an unchanged copy of a
    /// source object's text.
    pub fn replaceCopied(self: *Snapshot, reference: Ref, value: Object, copied: *const Copied) !void {
        try self.replace(reference, value);
        self.entries.getPtr(reference.id).?.copied = copied;
    }

    pub fn add(self: *Snapshot, value: Object) !Object {
        if (self.max_id == std.math.maxInt(u32)) return error.TooManyObjects;
        const id = self.max_id + 1;
        try self.entries.put(self.allocator, id, .{ .generation = 0, .value = value });
        self.max_id = id;
        return .{ .reference = .{ .id = id } };
    }

    pub fn replace(self: *Snapshot, reference: Ref, value: Object) !void {
        if (self.entries.getPtr(reference.id)) |entry| {
            if (entry.generation != reference.generation) return error.MissingPdfObject;
            entry.* = .{ .generation = entry.generation, .value = value };
            return;
        }
        if (self.under != null) {
            const generation = self.underGeneration(reference.id) orelse return error.MissingPdfObject;
            if (generation != reference.generation) return error.MissingPdfObject;
            try self.entries.put(self.allocator, reference.id, .{ .generation = reference.generation, .value = value });
            return;
        }
        const entry = self.baseEntry(reference.id) orelse return error.MissingPdfObject;
        if (entry.generation != reference.generation) return error.MissingPdfObject;
        try self.entries.put(self.allocator, reference.id, .{ .generation = reference.generation, .value = value });
    }

    pub fn save(self: *Snapshot, allocator: Allocator) ![]u8 {
        const ids = try self.sortedIds(self.allocator);
        const offsets = try self.allocator.alloc(usize, ids.len);
        const generations = try self.allocator.alloc(u16, ids.len);
        var output: std.Io.Writer.Allocating = .init(allocator);
        errdefer output.deinit();
        // Unmodified source objects are copied, so the source size is a good
        // first estimate of the output size.
        if (self.base) |base| try output.ensureUnusedCapacity(base.data.len + base.data.len / 16 + 4096) else {
            // New documents: mostly stream data.
            var estimate: usize = 4096 + ids.len * 24;
            var values = self.entries.valueIterator();
            while (values.next()) |entry| estimate += 64 + if (entry.value == .stream) entry.value.stream.data.len else 0;
            try output.ensureUnusedCapacity(estimate);
        }
        const writer = &output.writer;
        try writer.writeAll("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n");
        // /Size is one more than the largest object number written, as in
        // pdf-lib. max_id also counts the source's object streams, its xref
        // stream and free rows, none of which are written here: a larger
        // /Size makes incremental writers (e.g. digitorus/pdfsign) keep it and
        // readers then drop the objects appended past it.
        var largest: u32 = 0;
        for (ids, offsets, generations) |id, *offset, *generation| {
            if (id == 0) return error.InvalidObjectNumber;
            offset.* = output.written().len;
            const item = (try self.body(id)) orelse {
                offset.* = std.math.maxInt(usize);
                continue;
            };
            largest = @max(largest, id);
            generation.* = item.generation;
            try writeObjectHeader(writer, id, item.generation);
            try self.writeBody(writer, item.body);
            try writer.writeAll("\nendobj\n");
        }
        const xref = output.written().len;
        try writer.writeAll("xref\n0 1\n0000000000 65535 f \n");
        for (ids, offsets, generations) |id, offset, generation| {
            if (offset == std.math.maxInt(usize)) continue;
            if (offset > 9999999999) return error.PdfTooLarge;
            try writeXrefEntry(writer, id, offset, generation);
        }
        var trailer = try put(self.allocator, self.trailer, "Size", .{ .integer = @as(i64, largest) + 1 });
        trailer = try omit(self.allocator, trailer, &.{ "Prev", "XRefStm" });
        try writer.writeAll("trailer\n");
        try trailer.writeWithStringFormats(writer, &self.string_formats);
        try writer.print("\nstartxref\n{d}\n%%EOF\n", .{xref});
        return output.toOwnedSlice();
    }

    /// Serializes like pdf-lib's PDFStreamWriter (`useObjectStreams: true`):
    /// generation-0 non-stream objects are packed `objects_per_stream` to a
    /// Flate-compressed object stream, other objects stay top-level, and a
    /// compressed cross-reference stream replaces the xref table/trailer.
    pub fn saveWithObjectStreams(self: *Snapshot, allocator: Allocator, objects_per_stream: u32) ![]u8 {
        if (objects_per_stream == 0) return error.InvalidObjectsPerStream;
        return self.saveXrefStream(allocator, objects_per_stream, false);
    }

    /// Whether the base source stores objects in object streams.
    pub fn hasObjectStreams(self: *const Snapshot) bool {
        const base = self.base orelse return false;
        var iterator = base.entries.valueIterator();
        while (iterator.next()) |entry| if (entry.active and entry.compressed != null) return true;
        return false;
    }

    /// Default save: classic tables, except that sources with object streams
    /// keep their unmodified containers verbatim (no decompression) behind a
    /// cross-reference stream.
    pub fn saveAuto(self: *Snapshot, allocator: Allocator) ![]u8 {
        if (!self.hasObjectStreams()) return self.save(allocator);
        return self.saveXrefStream(allocator, null, true);
    }

    /// `pack`: put generation-0 non-stream objects into new object streams of
    /// this many objects. `preserve`: unmodified source objects that live in
    /// object streams stay in their original (copied) containers.
    fn saveXrefStream(self: *Snapshot, allocator: Allocator, pack: ?u32, preserve: bool) ![]u8 {
        const temporary = self.allocator;
        const ids = try self.sortedIds(temporary);
        const encrypt: ?Ref = if (self.trailer.get("Encrypt")) |value| (if (value == .reference) value.reference else null) else null;

        // Row per object number: type (0 free, 1 offset, 2 compressed), field 2, field 3.
        const Row = struct { id: u32, kind: u8, second: u64, third: u64 };
        var rows: std.ArrayList(Row) = .empty;
        var chunks: std.ArrayList(std.ArrayList(u32)) = .empty;
        var next_id: u32 = self.max_id + 1;
        var chunk_ids: std.ArrayList(u32) = .empty;
        var uncompressed: std.ArrayList(u32) = .empty;
        var items: std.AutoHashMapUnmanaged(u32, @typeInfo(@typeInfo(@typeInfo(@TypeOf(body)).@"fn".return_type.?).error_union.payload).optional.child) = .empty;
        try items.ensureTotalCapacity(temporary, @intCast(ids.len));
        var containers: std.AutoArrayHashMapUnmanaged(u32, void) = .empty;
        // A container is kept only if none of its objects was replaced or
        // removed: readers such as pdf-lib load every object in a container,
        // which would resurrect deleted objects.
        // Every object a kept container holds must also be current here
        // (count of current members == its /N), so stale copies from earlier
        // revisions cannot reappear either.
        var dirty: std.AutoHashMapUnmanaged(u32, void) = .empty;
        if (preserve) {
            var members: std.AutoHashMapUnmanaged(u32, u64) = .empty;
            var iterator = self.base.?.entries.iterator();
            while (iterator.next()) |entry| if (entry.value_ptr.compressed) |compressed| {
                const id = entry.key_ptr.*;
                if (self.entries.contains(id) or self.removed.contains(id) or !entry.value_ptr.active) {
                    try dirty.put(temporary, compressed.container, {});
                } else {
                    const count = try members.getOrPut(temporary, compressed.container);
                    count.value_ptr.* = if (count.found_existing) count.value_ptr.* + 1 else 1;
                }
            };
            var counts = members.iterator();
            while (counts.next()) |member| {
                const container = member.key_ptr.*;
                const declared: ?u64 = blk: {
                    const entry = self.base.?.entries.get(container) orelse break :blk null;
                    const value = self.base.?.resolve(.{ .id = container, .generation = entry.generation }, 0) catch break :blk null;
                    const n = value.get("N") orelse break :blk null;
                    break :blk n.unsigned() catch null;
                };
                if (declared == null or declared.? != member.value_ptr.*) try dirty.put(temporary, container, {});
            }
        }
        for (ids) |id| {
            if (id == 0) return error.InvalidObjectNumber;
            if (preserve and !self.entries.contains(id)) if (self.base.?.entries.get(id).?.compressed) |compressed| if (!dirty.contains(compressed.container)) {
                try containers.put(temporary, compressed.container, {});
                try rows.append(temporary, .{ .id = id, .kind = 2, .second = compressed.container, .third = compressed.index });
                continue;
            };
            const entry = (try self.body(id)) orelse continue;
            items.putAssumeCapacity(id, entry);
            const is_stream = switch (entry.body) {
                .raw => |raw| raw.stream,
                .value => |value| value == .stream,
                .copied => |copied| copied.template.raw.stream,
            };
            const is_encrypt = if (encrypt) |reference| reference.id == id and reference.generation == entry.generation else false;
            if (pack == null or is_encrypt or is_stream or entry.generation != 0) {
                try uncompressed.append(temporary, id);
                continue;
            }
            if (chunks.items.len == 0 or chunks.items[chunks.items.len - 1].items.len % pack.? == 0) {
                try chunks.append(temporary, .empty);
                if (next_id == std.math.maxInt(u32)) return error.TooManyObjects;
                try chunk_ids.append(temporary, next_id);
                next_id += 1;
            }
            const chunk = &chunks.items[chunks.items.len - 1];
            try rows.append(temporary, .{ .id = id, .kind = 2, .second = chunk_ids.items[chunk_ids.items.len - 1], .third = chunk.items.len });
            try chunk.append(temporary, id);
        }

        var output: std.Io.Writer.Allocating = .init(allocator);
        errdefer output.deinit();
        if (self.base) |base| try output.ensureUnusedCapacity(base.data.len + base.data.len / 16 + 4096);
        const writer = &output.writer;
        try writer.writeAll("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n");
        for (containers.keys()) |id| {
            const base = self.base.?;
            const entry = base.entries.get(id) orelse return error.MissingPdfObject;
            const raw = (try base.rawText(id)) orelse blk: {
                // Unusual container text (e.g. a wrong /Length): re-serialize it.
                const value = try base.resolve(.{ .id = id, .generation = entry.generation }, 0);
                try rows.append(temporary, .{ .id = id, .kind = 1, .second = output.written().len, .third = entry.generation });
                try writeObjectHeader(writer, id, entry.generation);
                try value.writeWithStringFormats(writer, &self.string_formats);
                try writer.writeAll("\nendobj\n");
                break :blk null;
            };
            if (raw) |text| {
                try rows.append(temporary, .{ .id = id, .kind = 1, .second = output.written().len, .third = entry.generation });
                try writeObjectHeader(writer, id, entry.generation);
                try text.write(writer);
                try writer.writeAll("\nendobj\n");
            }
        }
        for (uncompressed.items) |id| {
            const entry = items.get(id).?;
            try rows.append(temporary, .{ .id = id, .kind = 1, .second = output.written().len, .third = entry.generation });
            try writeObjectHeader(writer, id, entry.generation);
            try self.writeBody(writer, entry.body);
            try writer.writeAll("\nendobj\n");
        }
        for (chunks.items, chunk_ids.items) |chunk, stream_id| {
            // Each object stream's text and compressor state live only until
            // it is written: in `temporary` they would add up over hundreds
            // of streams (some 400 KB each) until the save returns.
            var chunk_arena = @import("arena.zig").Arena.init(allocator);
            defer chunk_arena.deinit();
            const scratch = chunk_arena.allocator();
            var offsets: std.Io.Writer.Allocating = .init(scratch);
            var bodies: std.Io.Writer.Allocating = .init(scratch);
            for (chunk.items) |id| {
                try objects.writeInteger(&offsets.writer, id);
                try offsets.writer.writeByte(' ');
                try objects.writeInteger(&offsets.writer, @intCast(bodies.written().len));
                try offsets.writer.writeByte(' ');
                try self.writeBody(&bodies.writer, items.get(id).?.body);
                try bodies.writer.writeByte('\n');
            }
            const first = offsets.written().len;
            try offsets.writer.writeAll(bodies.written());
            const dictionary = try scratch.dupe(objects.Entry, &.{
                .{ .key = "Filter", .value = .{ .name = "FlateDecode" } },
                .{ .key = "Type", .value = .{ .name = "ObjStm" } },
                .{ .key = "N", .value = .{ .integer = @intCast(chunk.items.len) } },
                .{ .key = "First", .value = .{ .integer = @intCast(first) } },
            });
            const stream = Object{ .stream = .{ .dictionary = dictionary, .data = try @import("zlib_deflate.zig").compress(scratch, scratch, offsets.written()) } };
            try rows.append(temporary, .{ .id = stream_id, .kind = 1, .second = output.written().len, .third = 0 });
            try writer.print("{d} 0 obj\n", .{stream_id});
            try stream.writeWithStringFormats(writer, &self.string_formats);
            try writer.writeAll("\nendobj\n");
        }
        const xref_id = next_id;
        const xref_offset = output.written().len;
        try rows.append(temporary, .{ .id = xref_id, .kind = 1, .second = xref_offset, .third = 0 });
        try rows.append(temporary, .{ .id = 0, .kind = 0, .second = 0, .third = 65535 });
        try sortById(Row, temporary, rows.items, struct {
            fn id(row: Row) u32 {
                return row.id;
            }
        }.id);
        var max_second: u64 = 0;
        var max_third: u64 = 0;
        for (rows.items) |row| {
            max_second = @max(max_second, row.second);
            max_third = @max(max_third, row.third);
        }
        const widths = [3]u8{ 1, bytesFor(max_second), bytesFor(max_third) };
        var data: std.ArrayList(u8) = .empty;
        var index_entries: std.ArrayList(Object) = .empty;
        var start: usize = 0;
        while (start < rows.items.len) {
            var end = start + 1;
            while (end < rows.items.len and rows.items[end].id == rows.items[end - 1].id + 1) end += 1;
            try index_entries.append(temporary, .{ .integer = rows.items[start].id });
            try index_entries.append(temporary, .{ .integer = @intCast(end - start) });
            start = end;
        }
        for (rows.items) |row| {
            try appendBigEndian(temporary, &data, row.kind, widths[0]);
            try appendBigEndian(temporary, &data, row.second, widths[1]);
            try appendBigEndian(temporary, &data, row.third, widths[2]);
        }
        var trailer = try omit(temporary, self.trailer, &.{ "Prev", "XRefStm", "Size", "Type", "W", "Index", "Length", "Filter", "DecodeParms" });
        const width_values = try temporary.alloc(Object, 3);
        for (widths, width_values) |width, *value| value.* = .{ .integer = width };
        // Rows are left unencoded: compressing them costs more time than the
        // few bytes per object it saves are worth.
        const head = try temporary.dupe(objects.Entry, &.{
            .{ .key = "Type", .value = .{ .name = "XRef" } },
            .{ .key = "Size", .value = .{ .integer = @as(i64, xref_id) + 1 } },
            .{ .key = "W", .value = .{ .array = width_values } },
            .{ .key = "Index", .value = .{ .array = index_entries.items } },
        });
        const dictionary = try temporary.alloc(objects.Entry, head.len + trailer.dictionary.len);
        @memcpy(dictionary[0..head.len], head);
        @memcpy(dictionary[head.len..], trailer.dictionary);
        trailer = .{ .stream = .{ .dictionary = dictionary, .data = data.items } };
        try writer.print("{d} 0 obj\n", .{xref_id});
        try trailer.writeWithStringFormats(writer, &self.string_formats);
        try writer.print("\nendobj\n\nstartxref\n{d}\n%%EOF\n", .{xref_offset});
        return output.toOwnedSlice();
    }

    fn bytesFor(value: u64) u8 {
        var width: u8 = 1;
        var remaining = value >> 8;
        while (remaining != 0) : (remaining >>= 8) width += 1;
        return width;
    }

    fn appendBigEndian(allocator: Allocator, data: *std.ArrayList(u8), value: u64, width: u8) !void {
        var shift: u8 = width;
        while (shift > 0) {
            shift -= 1;
            try data.append(allocator, @truncate(value >> @intCast(@as(u32, shift) * 8)));
        }
    }
};

pub fn put(allocator: Allocator, dictionary: Object, key: []const u8, value: Object) !Object {
    if (dictionary != .dictionary) return error.ExpectedDictionary;
    const old = dictionary.dictionary;
    var found: ?usize = null;
    for (old, 0..) |entry, index| if (objects.keyEql(entry.key, key)) {
        found = index;
        break;
    };
    // Every slot is written below, so the copy skips the safety fill.
    const length = old.len + @intFromBool(found == null);
    const raw = allocator.rawAlloc(length * @sizeOf(objects.Entry), .of(objects.Entry), @returnAddress()) orelse return error.OutOfMemory;
    const entries = @as([*]objects.Entry, @ptrCast(@alignCast(raw)))[0..length];
    @memcpy(entries[0..old.len], old);
    if (found) |index| {
        entries[index].value = value;
        // Later duplicates of the key take the value too.
        for (entries[index + 1 ..]) |*entry| if (objects.keyEql(entry.key, key)) {
            entry.value = value;
        };
    } else entries[length - 1] = .{ .key = key, .value = value };
    return .{ .dictionary = entries };
}

/// Several `put`s on one dictionary without a copy per key: the entries are
/// copied once, then each `set` replaces matching keys in place (later
/// duplicates too) or appends, as `put` does.
pub const DictionaryBuilder = struct {
    entries: std.ArrayList(objects.Entry),

    pub fn init(allocator: Allocator, dictionary: Object, extra: usize) !DictionaryBuilder {
        if (dictionary != .dictionary) return error.ExpectedDictionary;
        var entries = try std.ArrayList(objects.Entry).initCapacity(allocator, dictionary.dictionary.len + extra);
        entries.appendSliceAssumeCapacity(dictionary.dictionary);
        return .{ .entries = entries };
    }

    pub fn set(self: *DictionaryBuilder, allocator: Allocator, key: []const u8, value: Object) !void {
        var found = false;
        for (self.entries.items) |*entry| if (objects.keyEql(entry.key, key)) {
            entry.value = value;
            found = true;
        };
        if (!found) try self.entries.append(allocator, .{ .key = key, .value = value });
    }

    pub fn remove(self: *DictionaryBuilder, key: []const u8) void {
        var index: usize = 0;
        while (index < self.entries.items.len) {
            if (objects.keyEql(self.entries.items[index].key, key)) {
                _ = self.entries.orderedRemove(index);
            } else index += 1;
        }
    }

    pub fn get(self: *const DictionaryBuilder, key: []const u8) ?Object {
        for (self.entries.items) |entry| if (objects.keyEql(entry.key, key)) return entry.value;
        return null;
    }

    pub fn object(self: *const DictionaryBuilder) Object {
        return .{ .dictionary = self.entries.items };
    }
};

test "a dictionary builder sets keys as successive puts would" {
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    const allocator = arena.allocator();
    const original = Object{ .dictionary = try allocator.dupe(objects.Entry, &.{
        .{ .key = "A", .value = .{ .integer = 1 } },
        .{ .key = "B", .value = .{ .integer = 2 } },
        .{ .key = "A", .value = .{ .integer = 3 } },
    }) };
    var expected = original;
    var builder = try DictionaryBuilder.init(allocator, original, 1);
    for ([_]struct { []const u8, i64 }{ .{ "A", 9 }, .{ "C", 4 }, .{ "B", 5 }, .{ "C", 6 }, .{ "D", 7 } }) |step| {
        expected = try put(allocator, expected, step[0], .{ .integer = step[1] });
        try builder.set(allocator, step[0], .{ .integer = step[1] });
    }
    try std.testing.expectEqual(expected.dictionary.len, builder.object().dictionary.len);
    for (expected.dictionary, builder.object().dictionary) |left, right| {
        try std.testing.expectEqualStrings(left.key, right.key);
        try std.testing.expectEqual(left.value.integer, right.value.integer);
    }
    try std.testing.expectEqual(@as(i64, 5), builder.get("B").?.integer);
    try std.testing.expectError(error.ExpectedDictionary, DictionaryBuilder.init(allocator, .null, 0));
}

pub fn omit(allocator: Allocator, dictionary: Object, keys: []const []const u8) !Object {
    if (dictionary != .dictionary) return error.ExpectedDictionary;
    var entries: std.ArrayList(objects.Entry) = .empty;
    for (dictionary.dictionary) |entry| {
        var skip = false;
        for (keys) |key| if (objects.keyEql(entry.key, key)) {
            skip = true;
            break;
        };
        if (!skip) try entries.append(allocator, entry);
    }
    return .{ .dictionary = try entries.toOwnedSlice(allocator) };
}

test "compressed objects and xref streams release memory on every allocation failure" {
    var input: std.Io.Writer.Allocating = .init(std.testing.allocator);
    defer input.deinit();
    const compressed = [_]u8{ 120, 156, 51, 84, 48, 80, 48, 82, 48, 54, 81, 176, 177, 81, 208, 15, 169, 44, 72, 85, 208, 119, 78, 44, 73, 204, 201, 79, 87, 208, 15, 72, 76, 79, 45, 86, 48, 82, 48, 80, 8, 82, 176, 179, 67, 82, 1, 145, 208, 119, 206, 47, 205, 43, 81, 48, 80, 208, 247, 206, 76, 41, 86, 136, 142, 85, 176, 179, 3, 0, 59, 11, 21, 155 };
    const writer = &input.writer;
    try writer.writeAll("%PDF-1.7\n");
    const container_offset = input.written().len;
    try writer.print("3 0 obj\n<< /Type /ObjStm /N 2 /First 9 /Filter /FlateDecode /Length {d} >>\nstream\n", .{compressed.len});
    try writer.writeAll(&compressed);
    try writer.writeAll("\nendstream\nendobj\n");
    const xref_offset = input.written().len;
    try writer.writeAll("4 0 obj\n<< /Type /XRef /Root 1 0 R /Size 5 /W [1 4 2] /Length 35 >>\nstream\n");
    const rows = [_][3]u32{ .{ 0, 0, 65535 }, .{ 2, 3, 0 }, .{ 2, 3, 1 }, .{ 1, @intCast(container_offset), 0 }, .{ 1, @intCast(xref_offset), 0 } };
    for (rows) |row| {
        try writer.writeByte(@intCast(row[0]));
        try writer.writeInt(u32, row[1], .big);
        try writer.writeInt(u16, @intCast(row[2]), .big);
    }
    try writer.print("\nendstream\nendobj\nstartxref\n{d}\n%%EOF\n", .{xref_offset});
    var backing = std.testing.FailingAllocator.init(std.testing.allocator, .{ .resize_fail_index = 0 });
    try std.testing.checkAllAllocationFailures(backing.allocator(), exerciseCompressedLoad, .{input.written()});
}

fn exerciseCompressedLoad(allocator: Allocator, bytes: []const u8) !void {
    const source = try Source.load(allocator, bytes);
    defer source.deinit(allocator);
    var arena = @import("arena.zig").Arena.init(allocator);
    defer arena.deinit();
    var snapshot = try source.snapshot(arena.allocator());
    const output = snapshot.save(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer allocator.free(output);
    const reopened = try Source.load(allocator, output);
    defer reopened.deinit(allocator);
    const root = try reopened.dereference(reopened.trailer.get("Root").?);
    try std.testing.expectEqualStrings("Catalog", root.get("Type").?.name);
}

test "unmodified objects keep exactly their value text, whatever lies between them" {
    const allocator = std.testing.allocator;
    var file: std.ArrayList(u8) = .empty;
    defer file.deinit(allocator);
    try file.appendSlice(allocator, "%PDF-1.4\n");
    var offsets: [5]usize = undefined;
    const bodies = [_][]const u8{
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n% an unlisted older revision follows\n4 0 obj\n(old) endobj\n",
        "3 0 obj\n(a string with endobj inside) \nendobj\n",
        "4 0 obj\n[1 2 3]\n  endobj\n",
        "5 0 obj\n<< /Length 6 >>\nstream\nendobj\nendstream\nendobj\n",
    };
    for (bodies, &offsets) |body, *offset| {
        offset.* = file.items.len;
        try file.appendSlice(allocator, body);
    }
    const xref = file.items.len;
    try file.appendSlice(allocator, "xref\n0 6\n0000000000 65535 f \n");
    for (offsets) |offset| try file.print(allocator, "{d:0>10} 00000 n \n", .{offset});
    try file.print(allocator, "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{d}\n%%EOF\n", .{xref});
    const source = try Source.load(allocator, file.items);
    defer source.deinit(allocator);
    try std.testing.expectEqualStrings("<< /Type /Pages /Kids [] /Count 0 >>", (try source.rawText(2)).?.text);
    try std.testing.expectEqualStrings("(a string with endobj inside)", (try source.rawText(3)).?.text);
    try std.testing.expectEqualStrings("[1 2 3]", (try source.rawText(4)).?.text);
    const stream = (try source.rawText(5)).?;
    try std.testing.expect(stream.stream);
}
