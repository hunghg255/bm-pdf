const std = @import("std");
const parser = @import("parser.zig");
const forms = @import("forms.zig");
const Object = parser.Object;
pub const keys = [_][]const u8{ "Title", "Author", "Subject", "Keywords", "Creator", "Producer", "CreationDate", "ModDate" };

pub fn info(snapshot: *parser.Snapshot) !Object {
    return snapshot.dereference(snapshot.trailer.get("Info") orelse .null) catch |failure| return if (failure == error.MissingPdfObject) .null else failure;
}

pub fn ensureInfo(snapshot: *parser.Snapshot) !Object {
    const current = try info(snapshot);
    if (current == .dictionary) return current;
    const empty = Object{ .dictionary = &.{} };
    snapshot.trailer = try parser.put(snapshot.allocator, snapshot.trailer, "Info", try snapshot.add(empty));
    return empty;
}

pub fn read(snapshot: *parser.Snapshot, allocator: std.mem.Allocator, field: u32, decode: forms.Decoder) !?[]const u8 {
    if (field >= keys.len) return error.InvalidMetadataField;
    const dictionary = try info(snapshot);
    if (dictionary != .dictionary) return null;
    const raw = dictionary.get(keys[field]) orelse return null;
    if (raw == .null) return null;
    const value = snapshot.dereference(raw) catch |failure| return if (failure == error.MissingPdfObject) null else failure;
    if (value == .null) return null;
    if (value != .string) return error.InvalidMetadataType;
    return try decode(allocator, value.string);
}

pub fn set(snapshot: *parser.Snapshot, field: u32, text: []const u8) !void {
    if (field >= keys.len) return error.InvalidMetadataField;
    if (!std.unicode.utf8ValidateSlice(text)) return error.InvalidUtf8;
    const value = if (field >= 6) Object{ .string = try snapshot.allocator.dupe(u8, text) } else try forms.unicode(snapshot.allocator, text);
    const dictionary = try parser.put(snapshot.allocator, try ensureInfo(snapshot), keys[field], value);
    const raw = snapshot.trailer.get("Info").?;
    if (raw == .reference) try snapshot.replace(raw.reference, dictionary) else snapshot.trailer = try parser.put(snapshot.allocator, snapshot.trailer, "Info", dictionary);
}

pub fn catalogReference(snapshot: *parser.Snapshot) !parser.Ref {
    if (snapshot.trailer.get("Root")) |root| {
        if (root != .reference or (try snapshot.dereference(root)) != .dictionary) return error.InvalidCatalog;
        return root.reference;
    }
    const dictionary = try parser.put(snapshot.allocator, .{ .dictionary = &.{} }, "Type", .{ .name = "Catalog" });
    const root = try snapshot.add(dictionary);
    snapshot.trailer = try parser.put(snapshot.allocator, snapshot.trailer, "Root", root);
    return root.reference;
}

pub fn language(snapshot: *parser.Snapshot, bytes: []const u8) !void {
    const reference = try catalogReference(snapshot);
    const dictionary = try snapshot.dereference(.{ .reference = reference });
    // pdf-lib writes the language as a literal string, unescaped.
    const text = try snapshot.allocator.dupe(u8, bytes);
    try snapshot.string_formats.own.put(snapshot.allocator, @intFromPtr(text.ptr), .{ .literal = true, .raw = text });
    try snapshot.replace(reference, try parser.put(snapshot.allocator, dictionary, "Lang", .{ .string = text }));
}

pub fn displayTitle(snapshot: *parser.Snapshot) !void {
    const reference = try catalogReference(snapshot);
    var dictionary = try snapshot.dereference(.{ .reference = reference });
    const raw = dictionary.get("ViewerPreferences") orelse Object.null;
    var preferences = try snapshot.dereference(raw);
    const missing = preferences == .null;
    if (missing) preferences = .{ .dictionary = &.{} };
    preferences = try parser.put(snapshot.allocator, preferences, "DisplayDocTitle", .{ .boolean = true });
    if (raw == .reference and !missing) try snapshot.replace(raw.reference, preferences) else {
        dictionary = try parser.put(snapshot.allocator, dictionary, "ViewerPreferences", if (missing) try snapshot.add(preferences) else preferences);
        try snapshot.replace(reference, dictionary);
    }
}
