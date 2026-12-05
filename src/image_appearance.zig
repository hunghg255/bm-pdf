const std = @import("std");
const parser = @import("parser.zig");
const forms = @import("forms.zig");
const widgets = @import("checkbox_appearance.zig");
const images = @import("images.zig");
const graphics = @import("graphics.zig");
const filters = @import("filters.zig");
const Object = parser.Object;

pub fn update(snapshot: *parser.Snapshot, workspace: std.mem.Allocator, raw: Object, image: *const images.Image, alignment: i32) !Object {
    const allocator = snapshot.allocator;
    const dictionary = try snapshot.dereference(raw);
    const rect = try forms.resolveKey(snapshot, dictionary, "Rect");
    if (rect != .array or rect.array.len != 4) return error.InvalidWidgetRectangle;
    var coordinates: [4]f64 = undefined;
    for (rect.array, &coordinates) |value, *number| number.* = try (try snapshot.dereference(value)).number();
    const physical: [2]f64 = .{ coordinates[2] - coordinates[0], coordinates[3] - coordinates[1] };
    const characteristics = try forms.resolveKey(snapshot, dictionary, "MK");
    const rotation_raw = try forms.resolveKey(snapshot, characteristics, "R");
    const rotation = widgets.reduced(if (rotation_raw == .null) 0 else try rotation_raw.number());
    const style = try forms.resolveKey(snapshot, dictionary, "BS");
    const border_raw = try forms.resolveKey(snapshot, style, "W");
    const border = if (border_raw == .null) @as(f64, 0) else try border_raw.number();
    const swap = rotation == 90 or rotation == 270;
    const width = physical[if (swap) 1 else 0];
    const height = physical[if (swap) 0 else 1];
    const factor = @min((width - 2 * border) / @as(f64, @floatFromInt(image.width)), (height - 2 * border) / @as(f64, @floatFromInt(image.height)));
    const scaled: [2]f64 = .{ @as(f64, @floatFromInt(image.width)) * factor, @as(f64, @floatFromInt(image.height)) * factor };
    var origin: [2]f64 = .{ border, border };
    if (alignment == 1) {
        origin[0] += (width - 2 * border) / 2 - scaled[0] / 2;
        origin[1] += (height - 2 * border) / 2 - scaled[1] / 2;
    } else if (alignment == 2) origin = .{ width - border - scaled[0], height - border - scaled[1] };
    try graphics.finite(&.{ physical[0], physical[1], border, scaled[0], scaled[1], origin[0], origin[1] });
    const translate: [2]f64 = switch (rotation) {
        90 => .{ physical[0], 0 },
        180 => physical,
        270 => .{ 0, physical[1] },
        else => .{ 0, 0 },
    };
    var output: std.Io.Writer.Allocating = .init(allocator);
    const writer = &output.writer;
    try graphics.matrix(writer, translate[0], translate[1], @as(f64, @floatFromInt(rotation)) * std.math.pi / 180, 0, 0, false);
    try writer.print("q\n1 0 0 1 {d} {d} cm\n1 0 0 1 0 0 cm\n{d} 0 0 {d} 0 0 cm\n1 0 0 1 0 0 cm\n/Image Do\nQ\n", .{ origin[0], origin[1], scaled[0], scaled[1] });
    const resources = try widgets.dictionary(allocator, &.{.{ .key = "XObject", .value = try widgets.dictionary(allocator, &.{.{ .key = "Image", .value = .{ .reference = image.reference orelse return error.InvalidImage } }}) }});
    const properties = try widgets.dictionary(allocator, &.{
        .{ .key = "Type", .value = .{ .name = "XObject" } },                                               .{ .key = "Subtype", .value = .{ .name = "Form" } },
        .{ .key = "BBox", .value = try widgets.numbers(allocator, &.{ 0, 0, physical[0], physical[1] }) }, .{ .key = "Matrix", .value = try widgets.numbers(allocator, &.{ 1, 0, 0, 1, 0, 0 }) },
        .{ .key = "Resources", .value = resources },                                                       .{ .key = "Filter", .value = .{ .name = "FlateDecode" } },
    });
    const stream = try snapshot.add(.{ .stream = .{ .dictionary = properties.dictionary, .data = try filters.compress(allocator, workspace, output.written()) } });
    const old = dictionary.get("AP") orelse Object.null;
    var appearances = try snapshot.dereference(old);
    if (appearances == .null) appearances = .{ .dictionary = &.{} };
    appearances = try parser.put(allocator, appearances, "N", stream);
    appearances = try parser.omit(allocator, appearances, &.{ "R", "D" });
    if (old == .reference) {
        try snapshot.replace(old.reference, appearances);
        return dictionary;
    }
    return parser.put(allocator, dictionary, "AP", appearances);
}
