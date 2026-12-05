const std = @import("std");
const parser = @import("parser.zig");
const metadata = @import("metadata.zig");
const Object = parser.Object;

fn resolve(snapshot: *parser.Snapshot, object: Object) !Object {
    return snapshot.dereference(object) catch |failure| return if (failure == error.MissingPdfObject) .null else failure;
}

pub const keys = [_][]const u8{ "HideToolbar", "HideMenubar", "HideWindowUI", "FitWindow", "CenterWindow", "DisplayDocTitle", "PickTrayByPDFSize", "NonFullScreenPageMode", "Direction", "PrintScaling", "Duplex", "NumCopies", "PrintPageRange" };
pub const Value = struct {
    flag: ?bool = null,
    name: ?[]const u8 = null,
    number: ?f64 = null,
    ranges: ?[]const f64 = null,
};

pub fn lookup(snapshot: *parser.Snapshot) !Object {
    const root = try snapshot.dereference(snapshot.trailer.get("Root") orelse .null);
    const value = try resolve(snapshot, root.get("ViewerPreferences") orelse .null);
    if (value != .null and value != .dictionary) return error.InvalidViewerPreferences;
    return value;
}

pub fn ensure(snapshot: *parser.Snapshot) !void {
    if (try lookup(snapshot) != .null) return;
    const reference = try metadata.catalogReference(snapshot);
    const root = try snapshot.dereference(.{ .reference = reference });
    const preferences = try snapshot.add(.{ .dictionary = &.{} });
    try snapshot.replace(reference, try parser.put(snapshot.allocator, root, "ViewerPreferences", preferences));
}

pub fn read(snapshot: *parser.Snapshot, allocator: std.mem.Allocator, field: u32) !Value {
    if (field >= keys.len) return error.InvalidViewerPreferenceField;
    const preferences = try lookup(snapshot);
    const object = try resolve(snapshot, preferences.get(keys[field]) orelse .null);
    if (field < 7) return .{ .flag = if (object == .boolean) object.boolean else null };
    if (field < 11) return .{ .name = if (object == .name) try allocator.dupe(u8, object.name) else null };
    if (field == 11) return .{ .number = switch (object) {
        .integer => |value| @floatFromInt(value),
        .real => |value| value,
        else => null,
    } };
    if (object != .array) return .{};
    if (object.array.len % 2 != 0) return error.InvalidPrintPageRange;
    const values = try allocator.alloc(f64, object.array.len);
    errdefer allocator.free(values);
    for (object.array, values) |raw, *value| {
        value.* = switch (try snapshot.dereference(raw)) {
            .integer => |number| @floatFromInt(number),
            .real => |number| number,
            else => return error.InvalidPrintPageRange,
        };
    }
    return .{ .ranges = values };
}

pub fn set(snapshot: *parser.Snapshot, field: u32, value: Value) !void {
    if (field >= keys.len) return error.InvalidViewerPreferenceField;
    const object: Object = if (field < 7) .{ .boolean = value.flag orelse return error.InvalidViewerPreferenceValue } else if (field < 11) .{ .name = try snapshot.allocator.dupe(u8, value.name orelse return error.InvalidViewerPreferenceValue) } else if (field == 11) number: {
        const number = value.number orelse return error.InvalidViewerPreferenceValue;
        if (!std.math.isFinite(number) or number < 1 or @trunc(number) != number) return error.InvalidViewerPreferenceValue;
        break :number .{ .real = number };
    } else ranges: {
        const numbers = value.ranges orelse return error.InvalidViewerPreferenceValue;
        if (numbers.len % 2 != 0) return error.InvalidPrintPageRange;
        const array = try snapshot.allocator.alloc(Object, numbers.len);
        for (numbers, array) |number, *item| {
            if (!std.math.isFinite(number)) return error.InvalidPrintPageRange;
            item.* = .{ .real = number };
        }
        break :ranges .{ .array = array };
    };
    try ensure(snapshot);
    const reference = try metadata.catalogReference(snapshot);
    const root = try snapshot.dereference(.{ .reference = reference });
    const raw = root.get("ViewerPreferences").?;
    const preferences = try parser.put(snapshot.allocator, try snapshot.dereference(raw), keys[field], object);
    if (raw == .reference) try snapshot.replace(raw.reference, preferences) else try snapshot.replace(reference, try parser.put(snapshot.allocator, root, "ViewerPreferences", preferences));
}
