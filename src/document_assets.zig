const std = @import("std");
const parser = @import("parser.zig");
const metadata = @import("metadata.zig");
const forms = @import("forms.zig");
const filters = @import("filters.zig");
const Object = parser.Object;
pub const FileOptions = struct {
    mime_type: ?[]const u8 = null,
    description: ?[]const u8 = null,
    creation_date: ?[]const u8 = null,
    modification_date: ?[]const u8 = null,
    af_relationship: ?[]const u8 = null,
};

fn child(snapshot: *parser.Snapshot, parent: Object, key: []const u8, array: bool) !Object {
    const raw = parent.get(key) orelse Object.null;
    if (raw == .null) return if (array) .{ .array = &.{} } else .{ .dictionary = &.{} };
    const value = try snapshot.dereference(raw);
    if (if (array) value != .array else value != .dictionary) return error.InvalidDocumentNameTree;
    return value;
}

fn putChild(snapshot: *parser.Snapshot, parent: Object, key: []const u8, value: Object) !Object {
    const raw = parent.get(key) orelse Object.null;
    if (raw == .reference) {
        try snapshot.replace(raw.reference, value);
        return parent;
    }
    return parser.put(snapshot.allocator, parent, key, value);
}

fn append(snapshot: *parser.Snapshot, parent: Object, key: []const u8, values: []const Object) !Object {
    const previous = try child(snapshot, parent, key, true);
    const updated = try snapshot.allocator.alloc(Object, previous.array.len + values.len);
    @memcpy(updated[0..previous.array.len], previous.array);
    @memcpy(updated[previous.array.len..], values);
    return putChild(snapshot, parent, key, .{ .array = updated });
}

fn registerName(snapshot: *parser.Snapshot, category: []const u8, label: []const u8, reference: Object, associated: bool) !void {
    const root = try metadata.catalogReference(snapshot);
    var catalog = try snapshot.dereference(.{ .reference = root });
    var names = try child(snapshot, catalog, "Names", false);
    var tree = try child(snapshot, names, category, false);
    tree = try append(snapshot, tree, "Names", &.{ try forms.unicode(snapshot.allocator, label), reference });
    names = try putChild(snapshot, names, category, tree);
    catalog = try putChild(snapshot, catalog, "Names", names);
    if (associated) catalog = try append(snapshot, catalog, "AF", &.{reference});
    try snapshot.replace(root, catalog);
}

pub fn file(snapshot: *parser.Snapshot, workspace: std.mem.Allocator, input: []const u8, label: []const u8, legacy: []const u8, options: FileOptions) !void {
    const allocator = snapshot.allocator;
    var params = try parser.put(allocator, .{ .dictionary = &.{} }, "Size", .{ .integer = @intCast(input.len) });
    if (options.creation_date) |value| params = try parser.put(allocator, params, "CreationDate", .{ .string = try allocator.dupe(u8, value) });
    if (options.modification_date) |value| params = try parser.put(allocator, params, "ModDate", .{ .string = try allocator.dupe(u8, value) });
    var dictionary = try parser.put(allocator, .{ .dictionary = &.{} }, "Type", .{ .name = "EmbeddedFile" });
    dictionary = try parser.put(allocator, dictionary, "Params", params);
    dictionary = try parser.put(allocator, dictionary, "Filter", .{ .name = "FlateDecode" });
    if (options.mime_type) |value| dictionary = try parser.put(allocator, dictionary, "Subtype", .{ .name = try allocator.dupe(u8, value) });
    const stream = try snapshot.add(.{ .stream = .{ .dictionary = dictionary.dictionary, .data = try filters.compress(allocator, workspace, input) } });
    var spec = try parser.put(allocator, .{ .dictionary = &.{} }, "Type", .{ .name = "Filespec" });
    spec = try parser.put(allocator, spec, "F", .{ .string = try allocator.dupe(u8, legacy) });
    spec = try parser.put(allocator, spec, "UF", try forms.unicode(allocator, label));
    spec = try parser.put(allocator, spec, "EF", try parser.put(allocator, .{ .dictionary = &.{} }, "F", stream));
    if (options.description) |value| if (value.len > 0) {
        spec = try parser.put(allocator, spec, "Desc", try forms.unicode(allocator, value));
    };
    if (options.af_relationship) |value| spec = try parser.put(allocator, spec, "AFRelationship", .{ .name = try allocator.dupe(u8, value) });
    try registerName(snapshot, "EmbeddedFiles", label, try snapshot.add(spec), true);
}

pub fn javaScript(snapshot: *parser.Snapshot, label: []const u8, script: []const u8) !void {
    const allocator = snapshot.allocator;
    var action = try parser.put(allocator, .{ .dictionary = &.{} }, "Type", .{ .name = "Action" });
    action = try parser.put(allocator, action, "S", .{ .name = "JavaScript" });
    action = try parser.put(allocator, action, "JS", try forms.unicode(allocator, script));
    try registerName(snapshot, "JavaScript", label, try snapshot.add(action), false);
}
