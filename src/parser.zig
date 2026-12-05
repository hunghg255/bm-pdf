const std = @import("std");
pub const objects = @import("objects.zig");
pub const Object = objects.Object;
pub const Ref = objects.Ref;
const Parser = objects.Parser;
const Allocator = std.mem.Allocator;
const filters = @import("filters.zig");

pub const Indirect = struct {
    offset: usize,
    generation: u16,
    active: bool,
    loading: bool = false,
    value: ?Object = null,
    compressed: ?struct { container: u32, index: u32 } = null,
    revision: usize = 0,
};

const ObjectStream = struct { data: []const u8, ids: []u32, offsets: []usize, first: usize };

pub const Source = struct {
    arena: std.heap.ArenaAllocator,
    data: []const u8 = "",
    entries: std.AutoHashMapUnmanaged(u32, Indirect) = .empty,
    trailer: Object = .null,
    object_streams: std.AutoHashMapUnmanaged(u32, ObjectStream) = .empty,
    revision: usize = 0,
    decoded_bytes: usize = 0,
    string_formats: objects.StringFormats = .{},
    header_version: @import("document_format.zig").HeaderVersion = .{},

    pub fn load(allocator: Allocator, input: []const u8) !*Source {
        const source = try allocator.create(Source);
        source.* = .{ .arena = .init(allocator) };
        errdefer source.deinit(allocator);
        const owned = source.arena.allocator();
        source.data = try owned.dupe(u8, input);
        source.header_version = try @import("document_format.zig").readVersion(source.data);
        const marker = std.mem.lastIndexOf(u8, input, "startxref") orelse return error.MissingStartXref;
        var tail = Parser{ .allocator = owned, .data = input, .position = marker + 9 };
        var offset = try tail.readUnsigned(usize);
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
            if (trailer.get("Encrypt")) |encryption| if (encryption != .null) return error.EncryptedPdf;
            if (trailer.get("XRefStm")) |supplement| {
                const hybrid_offset = try supplement.unsigned();
                if (seen.contains(hybrid_offset)) return error.CyclicXref;
                try seen.put(owned, hybrid_offset, {});
                _ = try source.readXrefStream(hybrid_offset, true);
            }
            source.revision += 1;
            if (trailer.get("Prev")) |previous| offset = try previous.unsigned() else break;
        }
        var iterator = source.entries.iterator();
        while (iterator.next()) |entry| {
            if (entry.value_ptr.active) _ = try source.resolve(.{ .id = entry.key_ptr.*, .generation = entry.value_ptr.generation }, 0);
        }
        const root = source.trailer.get("Root") orelse return error.MissingCatalog;
        const catalog = try source.dereference(root);
        if (catalog != .dictionary) return error.InvalidCatalog;
        return source;
    }

    pub fn deinit(self: *Source, allocator: Allocator) void {
        self.arena.deinit();
        allocator.destroy(self);
    }

    fn readXref(self: *Source, offset: usize) !Object {
        if (offset >= self.data.len) return error.InvalidXrefOffset;
        const allocator = self.arena.allocator();
        var parser = Parser{ .allocator = allocator, .data = self.data, .position = offset, .string_formats = &self.string_formats };
        if (!parser.keyword("xref")) return self.readXrefStream(offset, false);
        while (!parser.keyword("trailer")) {
            const first = try parser.readUnsigned(u32);
            const count = try parser.readUnsigned(u32);
            if (count > self.data.len or @as(u64, first) + count > @as(u64, std.math.maxInt(u32)) + 1) return error.InvalidXrefSubsection;
            for (0..count) |index| {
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
        const data = try filters.decode(self.arena.allocator(), try filters.resolve(self.arena.allocator(), stream, self));
        if (data.len > 256 * 1024 * 1024 - self.decoded_bytes) return error.DecodedStreamTooLarge;
        self.decoded_bytes += data.len;
        return data;
    }

    fn readXrefStream(self: *Source, offset: usize, override: bool) !Object {
        if (offset >= self.data.len) return error.InvalidXrefOffset;
        const allocator = self.arena.allocator();
        var header = Parser{ .allocator = allocator, .data = self.data, .position = offset, .string_formats = &self.string_formats };
        const reference = Ref{ .id = try header.readUnsigned(u32), .generation = try header.readUnsigned(u16) };
        const stream = try self.readObjectAt(offset, reference, 0);
        if (stream != .stream) return error.InvalidXrefStream;
        const kind = stream.get("Type") orelse return error.InvalidXrefStream;
        if (kind != .name or !std.mem.eql(u8, kind.name, "XRef")) return error.InvalidXrefStream;
        if (stream.get("Encrypt")) |encryption| if (encryption != .null) return error.EncryptedPdf;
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
        const data = try self.decoded(stream);
        var position: usize = 0;
        var section: usize = 0;
        while (section < sections.array.len) : (section += 2) {
            const first = try sections.array[section].unsigned();
            const count = try sections.array[section + 1].unsigned();
            if (first > total_size or count > total_size - first or count > (data.len - position) / row_size) return error.InvalidXrefStream;
            for (0..count) |index| {
                var fields: [3]u64 = @splat(0);
                for (sizes, &fields) |width, *field| {
                    for (data[position..][0..width]) |byte| field.* = (field.* << 8) | byte;
                    position += width;
                }
                if (sizes[0] == 0) fields[0] = 1;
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
                const previous = self.entries.get(id);
                if (previous == null or (override and previous.?.revision == self.revision)) try self.entries.put(allocator, id, entry);
            }
        }
        if (position != data.len) return error.InvalidXrefStream;
        return omit(allocator, .{ .dictionary = stream.stream.dictionary }, &.{ "Type", "W", "Index", "Length", "Filter", "DecodeParms" });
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
        const data = try self.decoded(stream);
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
        if (depth >= 128) return error.ObjectNestingTooDeep;
        const entry = self.entries.getPtr(reference.id) orelse return error.MissingPdfObject;
        if (!entry.active or entry.generation != reference.generation) return error.MissingPdfObject;
        if (entry.value) |value| return value;
        if (entry.loading) return error.CyclicStreamLength;
        entry.loading = true;
        defer entry.loading = false;
        if (entry.compressed) |compressed| {
            const container = try self.objectStream(compressed.container, depth + 1);
            const index = compressed.index;
            if (index >= container.ids.len or container.ids[index] != reference.id) return error.InvalidObjectStreamIndex;
            const start = container.first + container.offsets[index];
            const end = if (index + 1 < container.ids.len) container.first + container.offsets[index + 1] else container.data.len;
            var parser = Parser{ .allocator = self.arena.allocator(), .data = container.data[start..end], .string_formats = &self.string_formats };
            const value = try parser.value(0);
            parser.skip();
            if (parser.position != parser.data.len) return error.InvalidObjectStream;
            entry.value = value;
            return value;
        }
        const value = try self.readObjectAt(entry.offset, reference, depth);
        entry.value = value;
        return value;
    }

    fn readObjectAt(self: *Source, offset: usize, reference: Ref, depth: usize) anyerror!Object {
        if (offset >= self.data.len) return error.InvalidObjectOffset;
        var parser = Parser{ .allocator = self.arena.allocator(), .data = self.data, .position = offset, .string_formats = &self.string_formats };
        const id = try parser.readUnsigned(u32);
        const generation = try parser.readUnsigned(u16);
        if (id != reference.id or generation != reference.generation or !parser.keyword("obj")) return error.InvalidObjectHeader;
        var value = try parser.value(0);
        if (value == .dictionary and parser.keyword("stream")) {
            while (parser.position < self.data.len and (self.data[parser.position] == 32 or self.data[parser.position] == 9)) parser.position += 1;
            if (parser.position == self.data.len) return error.InvalidStream;
            if (self.data[parser.position] == 13) {
                parser.position += 1;
                if (parser.position < self.data.len and self.data[parser.position] == 10) parser.position += 1;
            } else if (self.data[parser.position] == 10) parser.position += 1 else return error.InvalidStream;
            var length = value.get("Length") orelse return error.MissingStreamLength;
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
            const dictionary = value.dictionary;
            value = .{ .stream = .{ .dictionary = dictionary, .data = bytes } };
        }
        if (!parser.keyword("endobj")) return error.MissingEndObject;
        return value;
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

    pub fn snapshot(self: *Source, allocator: Allocator) !Snapshot {
        var result = Snapshot{ .allocator = allocator, .trailer = self.trailer, .string_formats = .{ .context = self, .lookup = stringFormat } };
        errdefer result.entries.deinit(allocator);
        var iterator = self.entries.iterator();
        while (iterator.next()) |entry| {
            result.max_id = @max(result.max_id, entry.key_ptr.*);
            if (entry.value_ptr.active) {
                const value = entry.value_ptr.value orelse return error.MissingPdfObject;
                if (value == .stream) {
                    if (value.get("Type")) |kind| {
                        if (kind == .name and (std.mem.eql(u8, kind.name, "ObjStm") or std.mem.eql(u8, kind.name, "XRef"))) continue;
                    }
                }
                try result.entries.put(allocator, entry.key_ptr.*, .{
                    .generation = entry.value_ptr.generation,
                    .value = value,
                });
            }
        }
        return result;
    }
};

pub const Snapshot = struct {
    allocator: Allocator,
    entries: std.AutoHashMapUnmanaged(u32, struct { generation: u16, value: Object }) = .empty,
    max_id: u32 = 0,
    trailer: Object,
    string_formats: objects.StringFormats = .{},

    pub fn dereference(self: *const Snapshot, value: Object) !Object {
        var current = value;
        var depth: usize = 0;
        while (current == .reference) : (depth += 1) {
            if (depth >= 128) return error.ObjectNestingTooDeep;
            const entry = self.entries.get(current.reference.id) orelse return error.MissingPdfObject;
            if (entry.generation != current.reference.generation) return error.MissingPdfObject;
            current = entry.value;
        }
        return current;
    }

    pub fn add(self: *Snapshot, value: Object) !Object {
        if (self.max_id == std.math.maxInt(u32)) return error.TooManyObjects;
        const id = self.max_id + 1;
        try self.entries.put(self.allocator, id, .{ .generation = 0, .value = value });
        self.max_id = id;
        return .{ .reference = .{ .id = id } };
    }

    pub fn replace(self: *Snapshot, reference: Ref, value: Object) !void {
        const entry = self.entries.getPtr(reference.id) orelse return error.MissingPdfObject;
        if (entry.generation != reference.generation) return error.MissingPdfObject;
        entry.value = value;
    }

    pub fn save(self: *Snapshot, allocator: Allocator) ![]u8 {
        const ids = try self.allocator.alloc(u32, self.entries.count());
        var iterator = self.entries.keyIterator();
        var index: usize = 0;
        while (iterator.next()) |id| : (index += 1) ids[index] = id.*;
        std.mem.sort(u32, ids, {}, std.sort.asc(u32));
        const offsets = try self.allocator.alloc(usize, ids.len);
        var output: std.Io.Writer.Allocating = .init(allocator);
        errdefer output.deinit();
        const writer = &output.writer;
        try writer.writeAll("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n");
        for (ids, offsets) |id, *offset| {
            if (id == 0) return error.InvalidObjectNumber;
            offset.* = output.written().len;
            const entry = self.entries.get(id).?;
            try writer.print("{d} {d} obj\n", .{ id, entry.generation });
            try entry.value.writeWithStringFormats(writer, &self.string_formats);
            try writer.writeAll("\nendobj\n");
        }
        const xref = output.written().len;
        try writer.writeAll("xref\n0 1\n0000000000 65535 f \n");
        for (ids, offsets) |id, offset| {
            if (offset > 9999999999) return error.PdfTooLarge;
            try writer.print("{d} 1\n{d:0>10} {d:0>5} n \n", .{ id, offset, self.entries.get(id).?.generation });
        }
        var trailer = try put(self.allocator, self.trailer, "Size", .{ .integer = @as(i64, self.max_id) + 1 });
        trailer = try omit(self.allocator, trailer, &.{ "Prev", "XRefStm" });
        try writer.writeAll("trailer\n");
        try trailer.writeWithStringFormats(writer, &self.string_formats);
        try writer.print("\nstartxref\n{d}\n%%EOF\n", .{xref});
        return output.toOwnedSlice();
    }
};

pub fn put(allocator: Allocator, dictionary: Object, key: []const u8, value: Object) !Object {
    if (dictionary != .dictionary) return error.ExpectedDictionary;
    var found = false;
    for (dictionary.dictionary) |entry| if (std.mem.eql(u8, entry.key, key)) {
        found = true;
        break;
    };
    const entries = try allocator.alloc(objects.Entry, dictionary.dictionary.len + @intFromBool(!found));
    @memcpy(entries[0..dictionary.dictionary.len], dictionary.dictionary);
    for (entries[0..dictionary.dictionary.len]) |*entry| {
        if (std.mem.eql(u8, entry.key, key)) entry.value = value;
    }
    if (!found) entries[entries.len - 1] = .{ .key = key, .value = value };
    return .{ .dictionary = entries };
}

pub fn omit(allocator: Allocator, dictionary: Object, keys: []const []const u8) !Object {
    if (dictionary != .dictionary) return error.ExpectedDictionary;
    var entries: std.ArrayList(objects.Entry) = .empty;
    for (dictionary.dictionary) |entry| {
        var skip = false;
        for (keys) |key| if (std.mem.eql(u8, entry.key, key)) {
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
    var arena = std.heap.ArenaAllocator.init(allocator);
    defer arena.deinit();
    var snapshot = try source.snapshot(arena.allocator());
    const output = snapshot.save(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer allocator.free(output);
    const reopened = try Source.load(allocator, output);
    defer reopened.deinit(allocator);
    const root = try reopened.dereference(reopened.trailer.get("Root").?);
    try std.testing.expectEqualStrings("Catalog", root.get("Type").?.name);
}
