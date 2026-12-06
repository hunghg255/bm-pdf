const std = @import("std");
const parser = @import("parser.zig");
const Object = parser.Object;

pub const Copier = struct {
    source: *parser.Source,
    destination: *parser.Snapshot,
    references: std.AutoHashMapUnmanaged(parser.Ref, parser.Ref) = .empty,
    /// Graphs whose objects replace the source's, latest last (a document's
    /// import batches, when copying from the document itself).
    overlay: []const Layer = &.{},
    /// Where the strings being copied were parsed.
    formats: ?*const parser.objects.StringFormats = null,
    /// Stream data read from `source` is shared instead of copied (the
    /// destination keeps the source alive).
    share_source_data: bool = false,

    pub const Layer = struct { graph: *const parser.Snapshot, removed: *const parser.IdMap(void) };

    fn resolve(self: *Copier, reference: parser.Ref) !struct { value: Object, formats: *const parser.objects.StringFormats } {
        var index = self.overlay.len;
        while (index > 0) {
            index -= 1;
            const layer = self.overlay[index];
            if (layer.removed.contains(reference.id)) return .{ .value = .null, .formats = &self.source.string_formats };
            if (layer.graph.entries.get(reference.id)) |entry| return .{ .value = entry.value, .formats = &layer.graph.string_formats };
        }
        return .{ .value = try self.source.resolve(reference, 0), .formats = &self.source.string_formats };
    }

    /// Bytes for the destination: shared while copying from a source the
    /// destination keeps alive (the source's own objects, not the overlay's).
    fn own(self: *Copier, bytes: []const u8) ![]const u8 {
        return if (self.sharesSource()) bytes else uninitializedDupe(self.destination.allocator, bytes);
    }

    pub fn copy(self: *Copier, value: Object, depth: usize) anyerror!Object {
        if (depth >= 128) return error.CopyGraphTooDeep;
        const allocator = self.destination.allocator;
        return switch (value) {
            .reference => |reference| blk: {
                if (self.references.get(reference)) |mapped| break :blk .{ .reference = mapped };
                const target = try self.destination.add(.null);
                try self.references.put(allocator, reference, target.reference);
                const resolved = try self.resolve(reference);
                const outer = self.formats;
                self.formats = resolved.formats;
                defer self.formats = outer;
                const copied = try self.copy(resolved.value, depth + 1);
                if (try self.textCopy(reference, resolved.value, resolved.formats)) |text| {
                    try self.destination.replaceCopied(target.reference, copied, text);
                } else try self.destination.replace(target.reference, copied);
                break :blk target;
            },
            .name => |name| .{ .name = try self.own(name) },
            .string => |string| blk: {
                const format = (self.formats orelse &self.source.string_formats).own.get(@intFromPtr(string.ptr));
                // Formats are keyed by address: an empty string needs one of its own.
                const data = if (format != null and string.len == 0) (try allocator.alloc(u8, 1))[0..0] else try self.own(string);
                if (format) |style| try self.destination.string_formats.own.put(allocator, @intFromPtr(data.ptr), .{ .literal = style.literal, .raw = try self.own(style.raw) });
                break :blk .{ .string = data };
            },
            .array => |values| blk: {
                if (self.sharesSource() and plain(values, depth)) break :blk value;
                const output = try uninitialized(allocator, Object, values.len);
                for (values, output) |item, *target| target.* = try self.copy(item, depth + 1);
                break :blk .{ .array = output };
            },
            .dictionary => |values| blk: {
                if (self.sharesSource() and plainEntries(values, depth)) break :blk value;
                var dictionary = value;
                if (value.get("Type")) |kind| {
                    if (kind == .name and std.mem.eql(u8, kind.name, "Page")) dictionary = try parser.omit(allocator, dictionary, &.{"Parent"});
                }
                break :blk .{ .dictionary = try self.entries(dictionary.dictionary, depth + 1) };
            },
            .stream => |stream| .{ .stream = .{
                .dictionary = if (self.sharesSource() and plainEntries(stream.dictionary, depth)) stream.dictionary else try self.entries(stream.dictionary, depth + 1),
                .data = try self.own(stream.data),
            } },
            else => value,
        };
    }

    /// For a source object copied unchanged, its text with the copy's
    /// references, written instead of re-serializing the copy. Null where
    /// the text does not hold exactly the references the parsed value
    /// does (repeated keys, for one), or the copy differs from the source
    /// (a page loses /Parent).
    fn textCopy(self: *Copier, reference: parser.Ref, value: Object, formats: *const parser.objects.StringFormats) !?*const parser.Snapshot.Copied {
        if (!self.share_source_data or formats != &self.source.string_formats) return null;
        if (value == .dictionary) if (value.get("Type")) |kind| if (kind == .name and std.mem.eql(u8, kind.name, "Page")) return null;
        const entry = self.source.entries.get(reference.id) orelse return null;
        if (entry.generation != reference.generation) return null;
        // Kept when the object was first read during a copy (whose parse
        // the value is), not for objects read before.
        const template = self.source.templates.get(reference.id) orelse return null;
        const spans = template.references;
        const allocator = self.destination.allocator;
        const mapped = try uninitialized(allocator, parser.Ref, spans.len);
        for (spans, mapped) |span, *target| target.* = self.references.get(span.reference) orelse return null;
        const result = try allocator.create(parser.Snapshot.Copied);
        result.* = .{ .template = template, .references = mapped };
        return result;
    }

    /// Whether values read from `source` can be used as they are.
    fn sharesSource(self: *const Copier) bool {
        return self.share_source_data and (self.formats == null or self.formats.? == &self.source.string_formats);
    }

    fn entries(self: *Copier, values: []const parser.objects.Entry, depth: usize) ![]parser.objects.Entry {
        const allocator = self.destination.allocator;
        const output = try uninitialized(allocator, parser.objects.Entry, values.len);
        for (values, output) |entry, *target| target.* = .{
            .key = try self.own(entry.key),
            .value = try self.copy(entry.value, depth),
        };
        return output;
    }
};

/// Arrays of numbers, names, booleans and nulls (nested arrays and
/// dictionaries of them too) read the
/// same in the destination: with the source kept alive they are shared, not
/// copied. (References must be renumbered, and strings carry their written
/// form in a per-document table, so either needs a copy.)
fn plain(values: []const Object, depth: usize) bool {
    if (depth >= 128) return false;
    for (values) |item| if (!plainValue(item, depth)) return false;
    return true;
}

/// Dictionaries likewise (a page's is never plain: it names its parent).
fn plainEntries(values: []const parser.objects.Entry, depth: usize) bool {
    if (depth >= 128) return false;
    for (values) |entry| if (!plainValue(entry.value, depth)) return false;
    return true;
}

fn plainValue(value: Object, depth: usize) bool {
    return switch (value) {
        .integer, .real, .name, .boolean, .null => true,
        .array => |inner| plain(inner, depth + 1),
        .dictionary => |inner| plainEntries(inner, depth + 1),
        else => false,
    };
}

/// Every element is written by the caller: skips the safety fill.
fn uninitialized(allocator: std.mem.Allocator, comptime T: type, length: usize) ![]T {
    if (length == 0) return &.{};
    const bytes = std.math.mul(usize, length, @sizeOf(T)) catch return error.OutOfMemory;
    const raw = allocator.rawAlloc(bytes, .of(T), @returnAddress()) orelse return error.OutOfMemory;
    return @as([*]T, @ptrCast(@alignCast(raw)))[0..length];
}

fn uninitializedDupe(allocator: std.mem.Allocator, bytes: []const u8) ![]u8 {
    const copy = try uninitialized(allocator, u8, bytes.len);
    @memcpy(copy, bytes);
    return copy;
}
