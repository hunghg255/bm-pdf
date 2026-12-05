const std = @import("std");
const parser = @import("parser.zig");
const Object = parser.Object;

fn replace(snapshot: *parser.Snapshot, raw: Object, value: Object) !Object {
    if (raw == .reference) {
        try snapshot.replace(raw.reference, value);
        return raw;
    }
    return value;
}

fn coordinates(snapshot: *parser.Snapshot, raw: Object, horizontal: f64, vertical: f64) !Object {
    const resolved = try snapshot.dereference(raw);
    if (resolved != .array) return raw;
    const values = try snapshot.allocator.dupe(Object, resolved.array);
    for (values, 0..) |*value, index| {
        const number = try snapshot.dereference(value.*);
        if (number == .integer or number == .real) {
            const scaled = try number.number() * (if (index % 2 == 0) horizontal else vertical);
            if (!std.math.isFinite(scaled)) return error.NonFiniteNumber;
            value.* = .{ .real = scaled };
        }
    }
    return replace(snapshot, raw, .{ .array = values });
}

fn annotation(snapshot: *parser.Snapshot, raw: Object, horizontal: f64, vertical: f64) !Object {
    var dictionary = try snapshot.dereference(raw);
    if (dictionary != .dictionary) return raw;
    for ([_][]const u8{ "RD", "CL", "Vertices", "QuadPoints", "L", "Rect" }) |key| {
        if (dictionary.get(key)) |value| dictionary = try parser.put(snapshot.allocator, dictionary, key, try coordinates(snapshot, value, horizontal, vertical));
    }
    if (dictionary.get("InkList")) |ink| {
        const lists = try snapshot.dereference(ink);
        if (lists == .array) {
            const values = try snapshot.allocator.dupe(Object, lists.array);
            for (values) |*value| value.* = try coordinates(snapshot, value.*, horizontal, vertical);
            dictionary = try parser.put(snapshot.allocator, dictionary, "InkList", try replace(snapshot, ink, .{ .array = values }));
        }
    }
    return replace(snapshot, raw, dictionary);
}

pub fn scale(snapshot: *parser.Snapshot, raw: Object, horizontal: f64, vertical: f64) !Object {
    const list = try snapshot.dereference(raw);
    if (list == .null) return raw;
    if (list != .array) return error.InvalidAnnotations;
    const values = try snapshot.allocator.dupe(Object, list.array);
    for (values) |*value| value.* = try annotation(snapshot, value.*, horizontal, vertical);
    return replace(snapshot, raw, .{ .array = values });
}
