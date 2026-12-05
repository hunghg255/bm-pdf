const std = @import("std");
const parser = @import("parser.zig");
const filters = @import("filters.zig");

pub const BoundingBox = struct { left: f64, bottom: f64, right: f64, top: f64 };
pub const Options = struct { page: u32, bounding_box: ?BoundingBox = null, transformation_matrix: ?[6]f64 = null };
pub const Info = struct { id: u32, width: f64, height: f64 };
pub const Embedded = struct {
    reference: parser.Ref = .{ .id = 0, .generation = 0 },
    source: ?u32 = null,
    original: ?parser.Object = null,
    frozen: ?parser.Object = null,
    box: BoundingBox,
    matrix: [6]f64,
};

pub fn form(snapshot: *parser.Snapshot, page: parser.Object, embedded: Embedded, workspace: std.mem.Allocator) !parser.Object {
    const allocator = snapshot.allocator;
    const raw = page.get("Contents") orelse return error.MissingPageContentsEmbedding;
    const contents = try snapshot.dereference(raw);
    const streams: []const parser.Object = if (contents == .array) contents.array else &.{raw};
    var output: std.Io.Writer.Allocating = .init(allocator);
    for (streams) |reference| {
        const stream = try filters.resolve(allocator, try snapshot.dereference(reference), snapshot);
        const decoded = try filters.decode(allocator, stream);
        if (output.written().len >= filters.max_decoded_size or decoded.len > filters.max_decoded_size - output.written().len - 1) return error.DecodedStreamTooLarge;
        try output.writer.writeAll(decoded);
        try output.writer.writeByte('\n');
    }
    const bounds = [_]f64{ embedded.box.left, embedded.box.bottom, embedded.box.right, embedded.box.top };
    const box = try allocator.alloc(parser.Object, 4);
    for (box, bounds) |*value, number| value.* = .{ .real = number };
    const matrix = try allocator.alloc(parser.Object, 6);
    for (matrix, embedded.matrix) |*value, number| value.* = .{ .real = number };
    const dictionary = try allocator.dupe(parser.objects.Entry, &.{
        .{ .key = "Type", .value = .{ .name = "XObject" } },
        .{ .key = "Subtype", .value = .{ .name = "Form" } },
        .{ .key = "FormType", .value = .{ .integer = 1 } },
        .{ .key = "Filter", .value = .{ .name = "FlateDecode" } },
        .{ .key = "BBox", .value = .{ .array = box } },
        .{ .key = "Matrix", .value = .{ .array = matrix } },
        .{ .key = "Resources", .value = page.get("Resources") orelse .{ .dictionary = &.{} } },
    });
    return .{ .stream = .{ .dictionary = dictionary, .data = try filters.compress(allocator, workspace, output.written()) } };
}
