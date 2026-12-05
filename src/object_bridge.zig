const std = @import("std");
const parser = @import("parser.zig");
const Object = parser.Object;
pub const Edit = struct { reference: parser.Ref, data: ?[]const u8 = null };
const Pending = struct { reference: parser.Ref, dictionary: Object, body: []const u8, start: usize, index: usize };

pub fn apply(snapshot: *parser.Snapshot, removed: *std.AutoHashMapUnmanaged(u32, void), edits: []const Edit) !void {
    const allocator = snapshot.allocator;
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
        } else if (snapshot.entries.get(edit.reference.id)) |entry| {
            if (entry.generation == edit.reference.generation) {
                try latest.put(allocator, edit.reference.id, index);
                _ = snapshot.entries.remove(edit.reference.id);
                try removed.put(allocator, edit.reference.id, {});
            }
        }
    }
    for (pending.items) |stream| {
        if (latest.get(stream.reference.id).? != stream.index) continue;
        const length = try (try snapshot.dereference(stream.dictionary.get("Length") orelse return error.MissingStreamLength)).unsigned();
        if (length > stream.body.len - stream.start) return error.InvalidStreamLength;
        var reader = parser.objects.Parser{ .allocator = allocator, .data = stream.body, .position = stream.start + length };
        if (!reader.keyword("endstream")) return error.MissingEndStream;
        reader.skip();
        if (reader.position != stream.body.len) return error.TrailingObjectData;
        try snapshot.replace(stream.reference, .{ .stream = .{ .dictionary = stream.dictionary.dictionary, .data = stream.body[stream.start..][0..length] } });
    }
}
