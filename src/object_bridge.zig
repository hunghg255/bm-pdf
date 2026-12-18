const std = @import("std");
const parser = @import("parser.zig");
const Object = parser.Object;
pub const Edit = struct { reference: parser.Ref, data: ?[]const u8 = null };
const Pending = struct { reference: parser.Ref, dictionary: Object, body: []const u8, start: usize, index: usize };

/// Applies `edits` to `snapshot`, which holds only what they change (with
/// `removed`, the numbers they delete): objects they do not name are read
/// from `current`, the graph as it is before them.
pub fn apply(snapshot: *parser.Snapshot, removed: *parser.IdMap(void), current: *const parser.Snapshot, edits: []const Edit) !void {
    const allocator = snapshot.allocator;
    const graph = Layered{ .edits = snapshot, .removed = removed, .current = current };
    var pending: std.ArrayList(Pending) = .empty;
    var latest: std.AutoHashMapUnmanaged(u32, usize) = .empty;
    for (edits, 0..) |edit, index| {
        if (edit.reference.id == 0) return error.InvalidObjectNumber;
        if (edit.data) |input| {
            try latest.put(allocator, edit.reference.id, index);
            const body = try allocator.dupe(u8, input);
            var reader = parser.objects.Parser{ .allocator = allocator, .data = body, .string_formats = &snapshot.string_formats };
            const value = try reader.value(0);
            if (value == .dictionary and reader.keyword("stream")) {
                while (reader.position < body.len and (body[reader.position] == 32 or body[reader.position] == 9)) reader.position += 1;
                if (reader.position == body.len) return error.InvalidStream;
                if (body[reader.position] == 13) {
                    reader.position += 1;
                    if (reader.position < body.len and body[reader.position] == 10) reader.position += 1;
                } else if (body[reader.position] == 10) reader.position += 1 else return error.InvalidStream;
                try pending.append(allocator, .{ .reference = edit.reference, .dictionary = value, .body = body, .start = reader.position, .index = index });
            } else {
                reader.skip();
                if (reader.position != body.len) return error.TrailingObjectData;
            }
            try snapshot.entries.put(allocator, edit.reference.id, .{ .generation = edit.reference.generation, .value = value });
            snapshot.max_id = @max(snapshot.max_id, edit.reference.id);
            _ = removed.remove(edit.reference.id);
        } else if (graph.generationOf(edit.reference.id)) |generation| {
            if (generation == edit.reference.generation) {
                try latest.put(allocator, edit.reference.id, index);
                _ = snapshot.entries.remove(edit.reference.id);
                try removed.put(allocator, edit.reference.id, {});
            }
        }
    }
    for (pending.items) |stream| {
        if (latest.get(stream.reference.id).? != stream.index) continue;
        const length = try (try graph.dereference(stream.dictionary.get("Length") orelse return error.MissingStreamLength)).unsigned();
        if (length > stream.body.len - stream.start) return error.InvalidStreamLength;
        var reader = parser.objects.Parser{ .allocator = allocator, .data = stream.body, .position = stream.start + length };
        if (!reader.keyword("endstream")) return error.MissingEndStream;
        reader.skip();
        if (reader.position != stream.body.len) return error.TrailingObjectData;
        try snapshot.replace(stream.reference, .{ .stream = .{ .dictionary = stream.dictionary.dictionary, .data = stream.body[stream.start..][0..length] } });
    }
}

/// The graph with the edits applied so far: the edited objects, then the
/// current graph for the rest.
const Layered = struct {
    edits: *const parser.Snapshot,
    removed: *const parser.IdMap(void),
    current: *const parser.Snapshot,

    fn generationOf(self: Layered, id: u32) ?u16 {
        if (self.edits.entries.get(id)) |entry| return entry.generation;
        if (self.removed.contains(id)) return null;
        return self.current.generationOf(id);
    }

    fn dereference(self: Layered, value: Object) !Object {
        var current = value;
        var depth: usize = 0;
        while (current == .reference) : (depth += 1) {
            if (depth >= 128) return error.ObjectNestingTooDeep;
            const id = current.reference.id;
            const entry = self.edits.entries.get(id) orelse if (self.removed.contains(id)) null else try self.current.get(id);
            const found = entry orelse return error.MissingPdfObject;
            if (found.generation != current.reference.generation) return error.MissingPdfObject;
            current = found.value;
        }
        return current;
    }
};
