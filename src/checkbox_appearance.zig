const std = @import("std");
const parser = @import("parser.zig");
const graphics = @import("graphics.zig");
const filters = @import("filters.zig");
const forms = @import("forms.zig");
const Object = parser.Object;
const Color = graphics.Color;

pub const Options = struct {
    x: f64 = 0,
    y: f64 = 0,
    width: f64 = 50,
    height: f64 = 50,
    border_width: f64 = 1,
    rotate: f64 = 0,
    hidden: bool = false,
    text_color: ?Color = .{},
    background_color: ?Color = .{ .red = 1, .green = 1, .blue = 1 },
    border_color: ?Color = .{},
    caption: ?[]const u8 = null,
};

pub fn dictionary(allocator: std.mem.Allocator, entries: []const parser.objects.Entry) !Object {
    return .{ .dictionary = try allocator.dupe(parser.objects.Entry, entries) };
}

pub fn numbers(allocator: std.mem.Allocator, values: []const f64) !Object {
    try graphics.finite(values);
    const output = try allocator.alloc(Object, values.len);
    for (values, output) |number, *value| value.* = .{ .real = number };
    return .{ .array = output };
}

fn components(allocator: std.mem.Allocator, color: Color) !Object {
    try graphics.validateColor(color);
    return switch (color.space) {
        .rgb => numbers(allocator, &.{ color.red, color.green, color.blue }),
        .gray => numbers(allocator, &.{color.gray}),
        .cmyk => numbers(allocator, &.{ color.cyan, color.magenta, color.yellow, color.key }),
    };
}

pub fn colorFrom(snapshot: *parser.Snapshot, raw: Object, factor: f64) !?Color {
    const value = try snapshot.dereference(raw);
    if (value != .array or (value.array.len != 1 and value.array.len != 3 and value.array.len != 4)) return null;
    var values: [4]f64 = @splat(0);
    for (value.array, 0..) |number, index| values[index] = (try (try snapshot.dereference(number)).number()) * factor;
    const color: Color = switch (value.array.len) {
        1 => .{ .space = .gray, .gray = values[0] },
        3 => .{ .red = values[0], .green = values[1], .blue = values[2] },
        else => .{ .space = .cmyk, .cyan = values[0], .magenta = values[1], .yellow = values[2], .key = values[3] },
    };
    try graphics.validateColor(color);
    return color;
}

pub fn defaultColor(snapshot: *parser.Snapshot, field: Object, decode: forms.Decoder) !?Color {
    const raw = try forms.resolveKey(snapshot, field, "DA");
    if (raw != .string) return null;
    const text = try decode(snapshot.allocator, raw.string);
    var tokens = std.mem.tokenizeAny(u8, text, " \t\r\n\x0c\x00");
    var operands: [4]f64 = @splat(0);
    var count: usize = 0;
    var result: ?Color = null;
    while (tokens.next()) |token| {
        if (std.fmt.parseFloat(f64, token)) |number| {
            if (count == 4) {
                std.mem.copyForwards(f64, operands[0..3], operands[1..4]);
                count = 3;
            }
            operands[count] = number;
            count += 1;
            continue;
        } else |_| {}
        const needed: usize = if (std.mem.eql(u8, token, "g")) 1 else if (std.mem.eql(u8, token, "rg")) 3 else if (std.mem.eql(u8, token, "k")) 4 else 0;
        if (needed != 0 and count >= needed) {
            result = try colorFrom(snapshot, try numbers(snapshot.allocator, operands[count - needed .. count]), 1);
        }
        count = 0;
    }
    return result;
}

fn setDefaultColor(snapshot: *parser.Snapshot, field: Object, color: Color) !Object {
    var output: std.Io.Writer.Allocating = .init(snapshot.allocator);
    try graphics.writeColor(color, &output.writer, false);
    try output.writer.writeAll("/dummy__noop 0 Tf");
    return parser.put(snapshot.allocator, field, "DA", .{ .string = output.written() });
}

pub fn reduced(angle: f64) u16 {
    const rotation = @rem(angle, 360);
    return if (rotation == 90) 90 else if (rotation == 180) 180 else if (rotation == 270) 270 else 0;
}

pub fn create(snapshot: *parser.Snapshot, field: parser.Ref, page: parser.Ref, options: Options, decode: forms.Decoder) !Object {
    const allocator = snapshot.allocator;
    try graphics.finite(&.{ options.x, options.y, options.width, options.height, options.border_width, options.rotate });
    if (options.border_width < 0 or @rem(options.rotate, 90) != 0) return error.InvalidWidgetOptions;
    const width = options.width + options.border_width;
    const height = options.height + options.border_width;
    const half = options.border_width / 2;
    const rotation = reduced(options.rotate);
    const rectangle: [4]f64 = switch (rotation) {
        90 => .{ options.x - height + half, options.y - half, height, width },
        180 => .{ options.x - width + half, options.y - height + half, width, height },
        270 => .{ options.x - half, options.y - width + half, height, width },
        else => .{ options.x - half, options.y - half, width, height },
    };
    var characteristics = try dictionary(allocator, &.{.{ .key = "R", .value = .{ .real = options.rotate } }});
    if (options.caption) |text| if (text.len > 0) {
        characteristics = try parser.put(allocator, characteristics, "CA", try forms.unicode(allocator, text));
    };
    if (options.background_color) |color| characteristics = try parser.put(allocator, characteristics, "BG", try components(allocator, color));
    if (options.border_color) |color| characteristics = try parser.put(allocator, characteristics, "BC", try components(allocator, color));
    var field_dictionary = try snapshot.dereference(.{ .reference = field });
    if (options.text_color) |color| {
        var appearance: std.Io.Writer.Allocating = .init(allocator);
        const previous = try forms.resolveKey(snapshot, field_dictionary, "DA");
        if (previous == .string) try appearance.writer.writeAll(try decode(allocator, previous.string));
        try appearance.writer.writeByte('\n');
        try graphics.writeColor(color, &appearance.writer, false);
        field_dictionary = try parser.put(allocator, field_dictionary, "DA", .{ .string = appearance.written() });
        try snapshot.replace(field, field_dictionary);
    }
    return dictionary(allocator, &.{
        .{ .key = "Type", .value = .{ .name = "Annot" } },
        .{ .key = "Subtype", .value = .{ .name = "Widget" } },
        .{ .key = "Parent", .value = .{ .reference = field } },
        .{ .key = "P", .value = .{ .reference = page } },
        .{ .key = "Rect", .value = try numbers(allocator, &.{ rectangle[0], rectangle[1], rectangle[0] + rectangle[2], rectangle[1] + rectangle[3] }) },
        .{ .key = "MK", .value = characteristics },
        .{ .key = "BS", .value = try dictionary(allocator, &.{.{ .key = "W", .value = .{ .real = options.border_width } }}) },
        .{ .key = "F", .value = .{ .integer = if (options.hidden) 6 else 4 } },
        .{ .key = "AS", .value = .{ .name = "Off" } },
    });
}

fn circle(writer: *std.Io.Writer, center: [2]f64, radius: f64, border_width: f64, border: ?Color, fill: ?Color) !void {
    try writer.writeAll("q\n");
    if (fill) |color| try graphics.writeColor(color, writer, false);
    if (border) |color| try graphics.writeColor(color, writer, true);
    const factor = radius * (4 * ((@sqrt(@as(f64, 2)) - 1) / 3));
    const left = center[0] - radius;
    const bottom = center[1] - radius;
    const right = left + radius * 2;
    const top = bottom + radius * 2;
    const middle: [2]f64 = .{ left + radius, bottom + radius };
    try graphics.finite(&.{ factor, left, bottom, right, top });
    try writer.print("{d} w\n[] 0 d\nq\n{d} {d} m\n{d} {d} {d} {d} {d} {d} c\n{d} {d} {d} {d} {d} {d} c\n{d} {d} {d} {d} {d} {d} c\n{d} {d} {d} {d} {d} {d} c\nQ\n{s}\nQ\n", .{
        border_width,                                                                                                 left,               middle[1],
        left,                                                                                                         middle[1] - factor, middle[0] - factor,
        bottom,                                                                                                       middle[0],          bottom,
        middle[0] + factor,                                                                                           bottom,             right,
        middle[1] - factor,                                                                                           right,              middle[1],
        right,                                                                                                        middle[1] + factor, middle[0] + factor,
        top,                                                                                                          middle[0],          top,
        middle[0] - factor,                                                                                           top,                left,
        middle[1] + factor,                                                                                           left,               middle[1],
        if (fill != null and border_width != 0) "B" else if (fill != null) "f" else if (border != null) "S" else "h",
    });
}

fn stream(snapshot: *parser.Snapshot, workspace: std.mem.Allocator, dimensions: [2]f64, border_width: f64, rotation: u16, border: Color, background: ?Color, mark: Color, on: bool, radio: bool) !Object {
    const allocator = snapshot.allocator;
    var output: std.Io.Writer.Allocating = .init(allocator);
    const writer = &output.writer;
    const translate: [2]f64 = switch (rotation) {
        90 => .{ dimensions[0], 0 },
        180 => dimensions,
        270 => .{ 0, dimensions[1] },
        else => .{ 0, 0 },
    };
    try graphics.matrix(writer, translate[0], translate[1], @as(f64, @floatFromInt(rotation)) * std.math.pi / 180, 0, 0, false);
    const swap = rotation == 90 or rotation == 270;
    const width = dimensions[if (swap) 1 else 0] - border_width;
    const height = dimensions[if (swap) 0 else 1] - border_width;
    if (radio) {
        const center: [2]f64 = .{ (width + border_width) / 2, (height + border_width) / 2 };
        const radius = @min(width, height) / 2;
        if (on) try writer.writeAll("q\n");
        try circle(writer, center, radius, border_width, border, background);
        if (on) {
            try circle(writer, center, radius * 0.45, 0, null, mark);
            try writer.writeAll("Q\n");
        }
    } else {
        try writer.writeAll("q\n");
        if (background) |color| try graphics.writeColor(color, writer, false);
        try graphics.writeColor(border, writer, true);
        try writer.print("{d} w\n[] 0 d\n1 0 0 1 {d} {d} cm\n0 0 m\n0 {d} l\n{d} {d} l\n{d} 0 l\nh\n{s}\nQ\n", .{ border_width, border_width / 2, border_width / 2, height, width, height, width, if (background != null and border_width != 0) "B" else if (background != null) "f" else "S" });
        if (on) {
            const size = @min(width, height) / 2;
            const low_x: f64 = -1 + 0.75;
            const low_y: f64 = -1 + 0.51;
            const high_x: f64 = 1 - 0.31;
            const high_y: f64 = 1 - 0.525;
            const start_x: f64 = -1 + 0.325;
            const start_y = -((start_x - low_x) * (high_x - low_x)) / (high_y - low_y) + low_y;
            try writer.writeAll("q\n");
            try graphics.writeColor(mark, writer, true);
            try writer.print("1.5 w\n1 0 0 1 {d} {d} cm\n{d} {d} m\n{d} {d} l\n{d} {d} l\nS\nQ\n", .{ width / 2, height / 2, start_x * size, start_y * size, low_x * size, low_y * size, high_x * size, high_y * size });
        }
    }
    const properties = try dictionary(allocator, &.{
        .{ .key = "Type", .value = .{ .name = "XObject" } },                                           .{ .key = "Subtype", .value = .{ .name = "Form" } },
        .{ .key = "BBox", .value = try numbers(allocator, &.{ 0, 0, dimensions[0], dimensions[1] }) }, .{ .key = "Matrix", .value = try numbers(allocator, &.{ 1, 0, 0, 1, 0, 0 }) },
        .{ .key = "Resources", .value = .{ .dictionary = &.{} } },                                     .{ .key = "Filter", .value = .{ .name = "FlateDecode" } },
    });
    return snapshot.add(.{ .stream = .{ .dictionary = properties.dictionary, .data = try filters.compress(allocator, workspace, output.written()) } });
}

pub fn update(snapshot: *parser.Snapshot, workspace: std.mem.Allocator, field_ref: parser.Ref, widget_raw: Object, on_name: []const u8, decode: forms.Decoder) !Object {
    return updateButton(snapshot, workspace, field_ref, widget_raw, on_name, false, decode);
}

pub fn updateRadio(snapshot: *parser.Snapshot, workspace: std.mem.Allocator, field_ref: parser.Ref, widget_raw: Object, on_name: []const u8, decode: forms.Decoder) !Object {
    return updateButton(snapshot, workspace, field_ref, widget_raw, on_name, true, decode);
}

fn updateButton(snapshot: *parser.Snapshot, workspace: std.mem.Allocator, field_ref: parser.Ref, widget_raw: Object, on_name: []const u8, radio: bool, decode: forms.Decoder) !Object {
    const allocator = snapshot.allocator;
    var field = try snapshot.dereference(.{ .reference = field_ref });
    var widget = try snapshot.dereference(widget_raw);
    const rectangle = try forms.resolveKey(snapshot, widget, "Rect");
    if (rectangle != .array or rectangle.array.len != 4) return error.InvalidWidgetRectangle;
    var coordinates: [4]f64 = undefined;
    for (&coordinates, rectangle.array) |*value, number| value.* = try (try snapshot.dereference(number)).number();
    const dimensions: [2]f64 = .{ coordinates[2] - coordinates[0], coordinates[3] - coordinates[1] };
    const characteristics = try forms.resolveKey(snapshot, widget, "MK");
    const rotation_raw = try forms.resolveKey(snapshot, characteristics, "R");
    const rotation = if (rotation_raw == .null) @as(f64, 0) else try rotation_raw.number();
    const style = try forms.resolveKey(snapshot, widget, "BS");
    const width_raw = try forms.resolveKey(snapshot, style, "W");
    const border_width = if (width_raw == .null) @as(f64, 0) else try width_raw.number();
    try graphics.finite(&.{ dimensions[0], dimensions[1], border_width, rotation });
    if (border_width < 0) return error.InvalidWidgetOptions;
    const border = (try colorFrom(snapshot, characteristics.get("BC") orelse .null, 1)) orelse Color{};
    const normal_background = try colorFrom(snapshot, characteristics.get("BG") orelse .null, 1);
    const down_background = try colorFrom(snapshot, characteristics.get("BG") orelse .null, 0.8);
    const widget_color = try defaultColor(snapshot, widget, decode);
    const mark = widget_color orelse (try defaultColor(snapshot, field, decode)) orelse Color{};
    if (widget_color != null) widget = try setDefaultColor(snapshot, widget, mark) else {
        field = try setDefaultColor(snapshot, field, mark);
        try snapshot.replace(field_ref, field);
        if (widget_raw == .reference and std.meta.eql(widget_raw.reference, field_ref)) widget = field;
    }
    var appearance = try forms.resolveKey(snapshot, widget, "AP");
    if (appearance == .null) appearance = .{ .dictionary = &.{} };
    for ([_][]const u8{ "N", "D" }, [_]?Color{ normal_background, down_background }) |key, background| {
        const states = try dictionary(allocator, &.{
            .{ .key = on_name, .value = try stream(snapshot, workspace, dimensions, border_width, reduced(rotation), border, background, mark, true, radio) },
            .{ .key = "Off", .value = try stream(snapshot, workspace, dimensions, border_width, reduced(rotation), border, background, mark, false, radio) },
        });
        appearance = try parser.put(allocator, appearance, key, states);
    }
    appearance = try parser.omit(allocator, appearance, &.{"R"});
    if (widget.get("AP")) |raw| {
        if (raw == .reference) {
            try snapshot.replace(raw.reference, appearance);
            return widget;
        }
    }
    return parser.put(allocator, widget, "AP", appearance);
}
