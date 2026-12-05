const std = @import("std");
const parser = @import("parser.zig");
const Object = parser.Object;

pub const Copier = struct {
    source: *parser.Source,
    destination: *parser.Snapshot,
    references: std.AutoHashMapUnmanaged(parser.Ref, parser.Ref) = .empty,

    pub fn copy(self: *Copier, value: Object, depth: usize) anyerror!Object {
        if (depth >= 128) return error.CopyGraphTooDeep;
        const allocator = self.destination.allocator;
        return switch (value) {
            .reference => |reference| blk: {
                if (self.references.get(reference)) |mapped| break :blk .{ .reference = mapped };
                const target = try self.destination.add(.null);
                try self.references.put(allocator, reference, target.reference);
                const resolved = try self.source.resolve(reference, 0);
                const copied = try self.copy(resolved, depth + 1);
                try self.destination.replace(target.reference, copied);
                break :blk target;
            },
            .name => |name| .{ .name = try allocator.dupe(u8, name) },
            .string => |string| blk: {
                const format = self.source.string_formats.own.get(@intFromPtr(string.ptr));
                const data = if (format != null and string.len == 0) (try allocator.alloc(u8, 1))[0..0] else try allocator.dupe(u8, string);
                if (format) |style| try self.destination.string_formats.own.put(allocator, @intFromPtr(data.ptr), .{ .literal = style.literal, .raw = try allocator.dupe(u8, style.raw) });
                break :blk .{ .string = data };
            },
            .array => |values| blk: {
                const output = try allocator.alloc(Object, values.len);
                for (values, output) |item, *target| target.* = try self.copy(item, depth + 1);
                break :blk .{ .array = output };
            },
            .dictionary => blk: {
                var dictionary = value;
                if (value.get("Type")) |kind| {
                    if (kind == .name and std.mem.eql(u8, kind.name, "Page")) dictionary = try parser.omit(allocator, dictionary, &.{"Parent"});
                }
                break :blk .{ .dictionary = try self.entries(dictionary.dictionary, depth + 1) };
            },
            .stream => |stream| .{ .stream = .{
                .dictionary = try self.entries(stream.dictionary, depth + 1),
                .data = try allocator.dupe(u8, stream.data),
            } },
            else => value,
        };
    }

    fn entries(self: *Copier, values: []const parser.objects.Entry, depth: usize) ![]parser.objects.Entry {
        const allocator = self.destination.allocator;
        const output = try allocator.alloc(parser.objects.Entry, values.len);
        for (values, output) |entry, *target| target.* = .{
            .key = try allocator.dupe(u8, entry.key),
            .value = try self.copy(entry.value, depth),
        };
        return output;
    }
};
