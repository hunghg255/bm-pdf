const std = @import("std");
const number_format = @import("number_format.zig");
const parser = @import("parser.zig");
const forms = @import("forms.zig");
const widget = @import("checkbox_appearance.zig");
const graphics = @import("graphics.zig");
const filters = @import("filters.zig");
const Object = parser.Object;
pub const Line = struct { encoded: []const u8, x: f64, y: f64, height: f64 = 0, selected: bool = false };
pub const Layout = struct { font: u32, font_name: []const u8, font_size: f64, lines: []const Line, line_height: ?f64 = null };
pub const ButtonLayout = struct { normal: Layout, down: Layout };
pub const Captions = struct { normal: []const u8, down: []const u8 };
pub const Info = struct {
    width: f64,
    height: f64,
    border_width: f64,
    widget_font_size: ?f64,
    field_font_size: ?f64,
    update_widget: bool,
    padding: f64,
};

pub fn info(snapshot: *parser.Snapshot, field_ref: parser.Ref, raw: Object, decode: forms.Decoder) !Info {
    const field = try snapshot.dereference(.{ .reference = field_ref });
    const dictionary = try snapshot.dereference(raw);
    const rectangle = try forms.resolveKey(snapshot, dictionary, "Rect");
    if (rectangle != .array or rectangle.array.len != 4) return error.InvalidWidgetRectangle;
    var values: [4]f64 = undefined;
    for (&values, rectangle.array) |*value, number| value.* = try (try snapshot.dereference(number)).number();
    const characteristics = try forms.resolveKey(snapshot, dictionary, "MK");
    const rotation_raw = try forms.resolveKey(snapshot, characteristics, "R");
    const rotation = widget.reduced(if (rotation_raw == .null) 0 else try rotation_raw.number());
    const style = try forms.resolveKey(snapshot, dictionary, "BS");
    const border_raw = try forms.resolveKey(snapshot, style, "W");
    const border_width = if (border_raw == .null) @as(f64, 0) else try border_raw.number();
    const width = values[2] - values[0];
    const height = values[3] - values[1];
    try graphics.finite(&.{ width, height, border_width });
    const swap = rotation == 90 or rotation == 270;
    const widget_font = try forms.defaultFont(snapshot, dictionary, decode);
    const field_font = try forms.defaultFont(snapshot, field, decode);
    const flags = try forms.fieldFlags(snapshot, .{ .reference = field_ref });
    const combed = try forms.kindOf(snapshot, field_ref) == .Text and flags & (1 << 24) != 0 and flags & ((1 << 12) | (1 << 13) | (1 << 20)) == 0 and field.get("MaxLen") != null;
    return .{
        .width = if (swap) height else width,
        .height = if (swap) width else height,
        .border_width = border_width,
        .widget_font_size = if (widget_font) |font| font.size else null,
        .field_font_size = if (field_font) |font| font.size else null,
        .update_widget = widget_font != null or (try widget.defaultColor(snapshot, dictionary, decode)) != null,
        .padding = if (combed) 0 else 1,
    };
}

fn setDefault(snapshot: *parser.Snapshot, dictionary: Object, color: graphics.Color, layout: Layout) !Object {
    var output: std.Io.Writer.Allocating = .init(snapshot.allocator);
    try graphics.writeColor(color, &output.writer, false);
    try (Object{ .name = layout.font_name }).write(&output.writer);
    try output.writer.print(" {f} Tf", .{ number_format.number(layout.font_size) });
    return parser.put(snapshot.allocator, dictionary, "DA", .{ .string = output.written() });
}

pub fn update(snapshot: *parser.Snapshot, workspace: std.mem.Allocator, field_ref: parser.Ref, raw: Object, layout: Layout, font_reference: Object, padding: f64, decode: forms.Decoder) !Object {
    return updateAppearance(snapshot, workspace, field_ref, raw, layout, null, font_reference, padding, decode);
}

pub fn updatePushButton(snapshot: *parser.Snapshot, workspace: std.mem.Allocator, field_ref: parser.Ref, raw: Object, layouts: ButtonLayout, font_reference: Object, decode: forms.Decoder) !Object {
    var normal = layouts.normal;
    var down = layouts.down;
    if (normal.font != down.font or !std.mem.eql(u8, normal.font_name, down.font_name)) return error.InvalidTextAppearance;
    try graphics.finite(&.{ normal.font_size, down.font_size });
    if (normal.font_size < 0 or down.font_size < 0) return error.InvalidTextAppearance;
    normal.font_size = @min(normal.font_size, down.font_size);
    down.font_size = normal.font_size;
    return updateAppearance(snapshot, workspace, field_ref, raw, normal, down, font_reference, 0, decode);
}

fn updateAppearance(snapshot: *parser.Snapshot, workspace: std.mem.Allocator, field_ref: parser.Ref, raw: Object, layout: Layout, down: ?Layout, font_reference: Object, padding: f64, decode: forms.Decoder) !Object {
    const allocator = snapshot.allocator;
    const dimensions = try info(snapshot, field_ref, raw, decode);
    try graphics.finite(&.{ layout.font_size, padding });
    if (layout.font_name.len == 0 or layout.font_size < 0) return error.InvalidTextAppearance;
    var dictionary = try snapshot.dereference(raw);
    const field = try snapshot.dereference(.{ .reference = field_ref });
    const characteristics = try forms.resolveKey(snapshot, dictionary, "MK");
    const rotation_raw = try forms.resolveKey(snapshot, characteristics, "R");
    const rotation = widget.reduced(if (rotation_raw == .null) 0 else try rotation_raw.number());
    const background = try widget.colorFrom(snapshot, characteristics.get("BG") orelse .null, 1);
    const border = try widget.colorFrom(snapshot, characteristics.get("BC") orelse .null, 1);
    const color = (try widget.defaultColor(snapshot, dictionary, decode)) orelse (try widget.defaultColor(snapshot, field, decode)) orelse graphics.Color{};
    if (dimensions.update_widget) dictionary = try setDefault(snapshot, dictionary, color, layout) else {
        const changed = try setDefault(snapshot, field, color, layout);
        try snapshot.replace(field_ref, changed);
        if (raw == .reference and std.meta.eql(raw.reference, field_ref)) dictionary = changed;
    }
    const normal_ref = try render(snapshot, workspace, dimensions, rotation, background, border, color, layout, font_reference, if (down != null) null else padding);
    const down_ref = if (down) |pressed| try render(snapshot, workspace, dimensions, rotation, try widget.colorFrom(snapshot, characteristics.get("BG") orelse .null, 0.8), border, color, pressed, font_reference, null) else null;
    const old = dictionary.get("AP") orelse Object.null;
    var appearances = try snapshot.dereference(old);
    if (appearances == .null) appearances = .{ .dictionary = &.{} };
    appearances = try parser.put(allocator, appearances, "N", normal_ref);
    appearances = try parser.omit(allocator, appearances, if (down_ref != null) &.{"R"} else &.{ "R", "D" });
    if (down_ref) |pressed| appearances = try parser.put(allocator, appearances, "D", pressed);
    if (old == .reference) {
        try snapshot.replace(old.reference, appearances);
        return dictionary;
    }
    return parser.put(allocator, dictionary, "AP", appearances);
}

fn render(snapshot: *parser.Snapshot, workspace: std.mem.Allocator, dimensions: Info, rotation: u16, background: ?graphics.Color, border: ?graphics.Color, color: graphics.Color, layout: Layout, font_reference: Object, padding: ?f64) !Object {
    const allocator = snapshot.allocator;
    var output: std.Io.Writer.Allocating = .init(allocator);
    const writer = &output.writer;
    const swap = rotation == 90 or rotation == 270;
    const physical: [2]f64 = if (swap) .{ dimensions.height, dimensions.width } else .{ dimensions.width, dimensions.height };
    const translate: [2]f64 = switch (rotation) {
        90 => .{ physical[0], 0 },
        180 => physical,
        270 => .{ 0, physical[1] },
        else => .{ 0, 0 },
    };
    try graphics.matrix(writer, translate[0], translate[1], @as(f64, @floatFromInt(rotation)) * std.math.pi / 180, 0, 0, false);
    try writer.writeAll("q\nq\n");
    if (background) |fill| try graphics.writeColor(fill, writer, false);
    if (border) |stroke| try graphics.writeColor(stroke, writer, true);
    const width = dimensions.width - dimensions.border_width;
    const height = dimensions.height - dimensions.border_width;
    try writer.print("{f} w\n[] 0 d\n1 0 0 1 {f} {f} cm\n0 0 m\n0 {f} l\n{f} {f} l\n{f} 0 l\nh\n{s}\nQ\n", .{ number_format.number(dimensions.border_width), number_format.number(dimensions.border_width / 2), number_format.number(dimensions.border_width / 2), number_format.number(height), number_format.number(width), number_format.number(height), number_format.number(width), if (background != null and dimensions.border_width != 0) "B" else if (background != null) "f" else if (border != null) "S" else "h" });
    if (padding) |inset| {
        const clip = dimensions.border_width + inset;
        const clip_width = dimensions.width - 2 * clip;
        const clip_height = dimensions.height - 2 * clip;
        if (layout.line_height) |line_height| {
            try graphics.finite(&.{line_height});
            for (layout.lines) |line| if (line.selected) {
                try graphics.finite(&.{ line.x, line.y, line.height });
                const extra = (line_height - line.height) / 2;
                const highlight_width = dimensions.width - 2 * dimensions.border_width;
                const highlight_height = line.height + extra;
                try writer.print("q\n0.6 0.7568627450980392 0.8549019607843137 rg\n0 w\n[] 0 d\n1 0 0 1 {f} {f} cm\n0 0 m\n0 {f} l\n{f} {f} l\n{f} 0 l\nh\nf\nQ\n", .{ number_format.number(line.x - inset), number_format.number(line.y - extra), number_format.number(highlight_height), number_format.number(highlight_width), number_format.number(highlight_height), number_format.number(highlight_width) });
            };
        }
        try writer.print("{f} {f} m\n{f} {f} l\n{f} {f} l\n{f} {f} l\nh\nW\nn\n/Tx BMC\nq\n", .{ number_format.number(clip), number_format.number(clip), number_format.number(clip), number_format.number(clip + clip_height), number_format.number(clip + clip_width), number_format.number(clip + clip_height), number_format.number(clip + clip_width), number_format.number(clip) });
    }
    try writer.writeAll("BT\n");
    try graphics.writeColor(color, writer, false);
    try (Object{ .name = layout.font_name }).write(writer);
    try writer.print(" {f} Tf\n", .{ number_format.number(layout.font_size) });
    for (layout.lines) |line| {
        try graphics.finite(&.{ line.x, line.y });
        if (line.encoded.len % 2 != 0) return error.InvalidTextAppearance;
        for (line.encoded) |byte| _ = std.fmt.charToDigit(byte, 16) catch return error.InvalidTextAppearance;
        if (output.written().len > filters.max_decoded_size or line.encoded.len > filters.max_decoded_size - output.written().len) return error.DecodedStreamTooLarge;
        try writer.print("1 0 0 1 {f} {f} Tm\n<{s}> Tj\n", .{ number_format.number(line.x), number_format.number(line.y), line.encoded });
    }
    try writer.writeAll(if (padding != null) "ET\nQ\nEMC\nQ\n" else "ET\nQ\n");
    const fonts = try widget.dictionary(allocator, &.{.{ .key = try allocator.dupe(u8, layout.font_name), .value = font_reference }});
    const properties = try widget.dictionary(allocator, &.{
        .{ .key = "Type", .value = .{ .name = "XObject" } },                                                        .{ .key = "Subtype", .value = .{ .name = "Form" } },
        .{ .key = "BBox", .value = try widget.numbers(allocator, &.{ 0, 0, physical[0], physical[1] }) },           .{ .key = "Matrix", .value = try widget.numbers(allocator, &.{ 1, 0, 0, 1, 0, 0 }) },
        .{ .key = "Resources", .value = try widget.dictionary(allocator, &.{.{ .key = "Font", .value = fonts }}) }, .{ .key = "Filter", .value = .{ .name = "FlateDecode" } },
    });
    return snapshot.add(.{ .stream = .{ .dictionary = properties.dictionary, .data = try filters.compress(allocator, workspace, output.written()) } });
}
