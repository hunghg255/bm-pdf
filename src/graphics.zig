const std = @import("std");
const Writer = std.Io.Writer;

pub const Color = struct {
    space: enum { rgb, gray, cmyk } = .rgb,
    red: f64 = 0,
    green: f64 = 0,
    blue: f64 = 0,
    gray: f64 = 0,
    cyan: f64 = 0,
    magenta: f64 = 0,
    yellow: f64 = 0,
    key: f64 = 0,

    fn validate(self: Color) !void {
        const values: []const f64 = switch (self.space) {
            .rgb => &.{ self.red, self.green, self.blue },
            .gray => &.{self.gray},
            .cmyk => &.{ self.cyan, self.magenta, self.yellow, self.key },
        };
        try finite(values);
        for (values) |value| if (value < 0 or value > 1) return error.InvalidColor;
    }

    fn write(self: Color, writer: *Writer, stroke: bool) !void {
        try self.validate();
        switch (self.space) {
            .rgb => try writer.print("{d} {d} {d} {s}\n", .{ self.red, self.green, self.blue, if (stroke) "RG" else "rg" }),
            .gray => try writer.print("{d} {s}\n", .{ self.gray, if (stroke) "G" else "g" }),
            .cmyk => try writer.print("{d} {d} {d} {d} {s}\n", .{ self.cyan, self.magenta, self.yellow, self.key, if (stroke) "K" else "k" }),
        }
    }
};

pub fn validateColor(color: Color) !void {
    try color.validate();
}
pub fn writeColor(color: Color, writer: *Writer, stroke: bool) !void {
    try color.write(writer, stroke);
}

pub const Blend = enum { Normal, Multiply, Screen, Overlay, Darken, Lighten, ColorDodge, ColorBurn, HardLight, SoftLight, Difference, Exclusion };
pub const State = struct {
    fill: ?f64 = null,
    stroke: ?f64 = null,
    blend: ?Blend = null,

    pub fn validate(self: State) !void {
        for ([_]?f64{ self.fill, self.stroke }) |optional| {
            if (optional) |value| {
                try finite(&.{value});
                if (value < 0 or value > 1) return error.InvalidOpacity;
            }
        }
    }

    pub fn empty(self: State) bool {
        return self.fill == null and self.stroke == null and self.blend == null;
    }
};

pub fn finite(values: []const f64) !void {
    for (values) |value| if (!std.math.isFinite(value)) return error.NonFiniteNumber;
}

pub fn matrix(writer: *Writer, x: f64, y: f64, rotation: f64, x_skew: f64, y_skew: f64, text: bool) !void {
    try finite(&.{ x, y, rotation, x_skew, y_skew });
    const cosine = @cos(rotation);
    const sine = @sin(rotation);
    const tangent_x = @tan(x_skew);
    const tangent_y = @tan(y_skew);
    try finite(&.{ tangent_x, tangent_y });
    if (text) {
        try writer.print("{d} {d} {d} {d} {d} {d} Tm\n", .{ cosine, sine + tangent_x, -sine + tangent_y, cosine, x, y });
    } else {
        try writer.print("1 0 0 1 {d} {d} cm\n{d} {d} {d} {d} 0 0 cm\n1 {d} {d} 1 0 0 cm\n", .{ x, y, cosine, sine, -sine, cosine, tangent_x, tangent_y });
    }
}

pub fn dash(writer: *Writer, values: []const f64, phase: f64, cap: ?u32) !void {
    try finite(values);
    try finite(&.{phase});
    if ((cap != null and cap.? > 2) or phase < 0) return error.InvalidLineStyle;
    var total: f64 = 0;
    for (values) |value| {
        if (value < 0) return error.InvalidDashPattern;
        total += value;
    }
    if (values.len > 0 and (total == 0 or !std.math.isFinite(total))) return error.InvalidDashPattern;
    if (cap) |value| if (value != 0) {
        try writer.print("{d} J\n", .{value});
    };
    try writer.writeByte('[');
    for (values) |value| try writer.print("{d} ", .{value});
    try writer.print("] {d} d\n", .{phase});
}
