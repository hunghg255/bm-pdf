const std = @import("std");
const graphics = @import("graphics.zig");
const Writer = std.Io.Writer;
const Point = struct { x: f64 = 0, y: f64 = 0 };

const Scanner = struct {
    input: []const u8,
    position: usize = 0,

    fn skip(self: *Scanner) void {
        while (self.position < self.input.len and std.mem.indexOfScalar(u8, " \t\r\n,", self.input[self.position]) != null) self.position += 1;
    }

    fn number(self: *Scanner) !f64 {
        self.skip();
        const start = self.position;
        if (self.position < self.input.len and (self.input[self.position] == '+' or self.input[self.position] == '-')) self.position += 1;
        var digits: usize = 0;
        while (self.position < self.input.len and std.ascii.isDigit(self.input[self.position])) : (self.position += 1) digits += 1;
        if (self.position < self.input.len and self.input[self.position] == '.') {
            self.position += 1;
            while (self.position < self.input.len and std.ascii.isDigit(self.input[self.position])) : (self.position += 1) digits += 1;
        }
        if (digits == 0) return error.InvalidSvgNumber;
        if (self.position < self.input.len and (self.input[self.position] == 'e' or self.input[self.position] == 'E')) {
            self.position += 1;
            if (self.position < self.input.len and (self.input[self.position] == '+' or self.input[self.position] == '-')) self.position += 1;
            const exponent = self.position;
            while (self.position < self.input.len and std.ascii.isDigit(self.input[self.position])) self.position += 1;
            if (exponent == self.position) return error.InvalidSvgNumber;
        }
        const value = std.fmt.parseFloat(f64, self.input[start..self.position]) catch return error.InvalidSvgNumber;
        if (!std.math.isFinite(value)) return error.InvalidSvgNumber;
        return value;
    }

    fn flag(self: *Scanner) !bool {
        self.skip();
        if (self.position == self.input.len) return error.InvalidSvgArcFlag;
        const value = self.input[self.position];
        if (value != '0' and value != '1') return error.InvalidSvgArcFlag;
        self.position += 1;
        return value == '1';
    }

    fn point(self: *Scanner, offset: Point) !Point {
        const horizontal = try self.number();
        const vertical = try self.number();
        const result = Point{ .x = horizontal + offset.x, .y = vertical + offset.y };
        try graphics.finite(&.{ result.x, result.y });
        return result;
    }
};

pub fn write(writer: *Writer, path: []const u8) !void {
    var scanner = Scanner{ .input = path };
    var current = Point{};
    var start = Point{};
    var control: ?Point = null;
    var command: u8 = 0;
    var moved = false;
    while (true) {
        scanner.skip();
        if (scanner.position == path.len) return;
        const next = path[scanner.position];
        if (std.ascii.isAlphabetic(next)) {
            if (std.mem.indexOfScalar(u8, "MmLlHhVvCcSsQqTtAaZz", next) == null) return error.InvalidSvgCommand;
            command = next;
            scanner.position += 1;
        } else if (command == 0) return error.MissingSvgCommand;
        const upper = std.ascii.toUpper(command);
        if (!moved and upper != 'M') return error.SvgMustBeginWithMove;
        const offset = if (std.ascii.isLower(command)) current else Point{};
        switch (upper) {
            'M', 'L' => {
                current = try scanner.point(offset);
                try emitPoint(writer, current, if (upper == 'M') "m" else "l");
                control = null;
                if (upper == 'M') {
                    start = current;
                    moved = true;
                    command = if (command == 'm') 'l' else 'L';
                }
            },
            'H', 'V' => {
                const value = try scanner.number();
                if (upper == 'H') current.x = value + offset.x else current.y = value + offset.y;
                try emitPoint(writer, current, "l");
                control = null;
            },
            'C', 'S' => {
                const first = if (upper == 'C') try scanner.point(offset) else reflected(current, control);
                const second = try scanner.point(offset);
                const end = try scanner.point(offset);
                try cubic(writer, first, second, end);
                current = end;
                control = second;
            },
            'Q', 'T' => {
                const previous = control;
                const quadratic = if (upper == 'Q') try scanner.point(offset) else reflected(current, control);
                const end = try scanner.point(offset);
                try graphics.finite(&.{ quadratic.x, quadratic.y });
                try writer.print("{d} {d} {d} {d} v\n", .{ quadratic.x, quadratic.y, end.x, end.y });
                control = if (command == 'T' and previous != null) previous else quadratic;
                current = end;
            },
            'A' => {
                const horizontal = try scanner.number();
                const vertical = try scanner.number();
                const rotation = try scanner.number();
                const large = try scanner.flag();
                const sweep = try scanner.flag();
                const end = try scanner.point(offset);
                try arc(writer, current, end, horizontal, vertical, rotation, large, sweep);
                const angle = @mod(rotation, 360) * (std.math.pi / 180.0);
                const dx = current.x / 2 - end.x / 2;
                const dy = current.y / 2 - end.y / 2;
                control = .{ .x = @cos(angle) * dx + @sin(angle) * dy, .y = @cos(angle) * dy - @sin(angle) * dx };
                current = end;
            },
            'Z' => {
                try writer.writeAll("h\n");
                current = start;
                command = 0;
            },
            else => unreachable,
        }
    }
}

fn reflected(point: Point, control: ?Point) Point {
    const previous = control orelse return point;
    return .{ .x = point.x + (point.x - previous.x), .y = point.y + (point.y - previous.y) };
}

fn emitPoint(writer: *Writer, point: Point, operator: []const u8) !void {
    try graphics.finite(&.{ point.x, point.y });
    try writer.print("{d} {d} {s}\n", .{ point.x, point.y, operator });
}

fn cubic(writer: *Writer, first: Point, second: Point, end: Point) !void {
    try graphics.finite(&.{ first.x, first.y, second.x, second.y, end.x, end.y });
    try writer.print("{d} {d} {d} {d} {d} {d} c\n", .{ first.x, first.y, second.x, second.y, end.x, end.y });
}

fn arc(writer: *Writer, start: Point, end: Point, radius_x: f64, radius_y: f64, rotation: f64, large: bool, sweep: bool) !void {
    if (start.x == end.x and start.y == end.y) return;
    var horizontal = @abs(radius_x);
    var vertical = @abs(radius_y);
    if (horizontal == 0 or vertical == 0) return emitPoint(writer, end, "l");
    const angle = @mod(rotation, 360) * (std.math.pi / 180.0);
    const cosine = @cos(angle);
    const sine = @sin(angle);
    const dx = start.x / 2 - end.x / 2;
    const dy = start.y / 2 - end.y / 2;
    const rotated_x = cosine * dx + sine * dy;
    const rotated_y = -sine * dx + cosine * dy;
    var unit_x = rotated_x / horizontal;
    var unit_y = rotated_y / vertical;
    var norm = unit_x * unit_x + unit_y * unit_y;
    try graphics.finite(&.{norm});
    if (norm > 1) {
        const factor = @sqrt(norm);
        horizontal *= factor;
        vertical *= factor;
        unit_x = rotated_x / horizontal;
        unit_y = rotated_y / vertical;
        norm = unit_x * unit_x + unit_y * unit_y;
    }
    if (norm == 0) return error.InvalidSvgArc;
    const sign: f64 = if (large == sweep) -1 else 1;
    const factor = sign * @sqrt(@max(0, (1 - norm) / norm));
    const center_x = factor * horizontal * unit_y;
    const center_y = -factor * vertical * unit_x;
    const center = Point{
        .x = cosine * center_x - sine * center_y + (start.x / 2 + end.x / 2),
        .y = sine * center_x + cosine * center_y + (start.y / 2 + end.y / 2),
    };
    const first_angle = std.math.atan2((rotated_y - center_y) / vertical, (rotated_x - center_x) / horizontal);
    const last_angle = std.math.atan2((-rotated_y - center_y) / vertical, (-rotated_x - center_x) / horizontal);
    var delta = @mod(last_angle - first_angle, 2 * std.math.pi);
    if (!sweep) delta -= 2 * std.math.pi;
    try graphics.finite(&.{ horizontal, vertical, center.x, center.y, first_angle, delta });
    const segments: usize = @intFromFloat(@ceil(@abs(delta) / (std.math.pi / 2.0 + 0.001)));
    if (segments == 0 or segments > 4) return error.InvalidSvgArc;
    const step = delta / @as(f64, @floatFromInt(segments));
    for (0..segments) |index| {
        const first = first_angle + @as(f64, @floatFromInt(index)) * step;
        const last = first + step;
        const alpha = (4.0 / 3.0) * @tan(step / 4);
        const first_unit = Point{ .x = @cos(first), .y = @sin(first) };
        const last_unit = Point{ .x = @cos(last), .y = @sin(last) };
        const first_control = ellipsePoint(center, horizontal, vertical, cosine, sine, .{ .x = first_unit.x - alpha * first_unit.y, .y = first_unit.y + alpha * first_unit.x });
        const second_control = ellipsePoint(center, horizontal, vertical, cosine, sine, .{ .x = last_unit.x + alpha * last_unit.y, .y = last_unit.y - alpha * last_unit.x });
        const endpoint = if (index + 1 == segments) end else ellipsePoint(center, horizontal, vertical, cosine, sine, last_unit);
        try cubic(writer, first_control, second_control, endpoint);
    }
}

fn ellipsePoint(center: Point, horizontal: f64, vertical: f64, cosine: f64, sine: f64, unit: Point) Point {
    return .{ .x = center.x + cosine * horizontal * unit.x - sine * vertical * unit.y, .y = center.y + sine * horizontal * unit.x + cosine * vertical * unit.y };
}

test "SVG shorthand, relative points, scientific notation and compact arc flags" {
    var output: Writer.Allocating = .init(std.testing.allocator);
    defer output.deinit();
    try write(&output.writer, "m1e1 20 5-5h10v5z M0 0 A10 10 0 0110 10");
    try std.testing.expect(std.mem.startsWith(u8, output.written(), "10 20 m\n15 15 l\n25 15 l\n25 20 l\nh\n"));
    try std.testing.expect(std.mem.endsWith(u8, output.written(), "10 10 c\n"));
}

test "SVG malformed paths fail instead of looping or emitting nonfinite numbers" {
    const invalid = [_][]const u8{ "L0 0", "M", "M0", "M0 0 R1 2", "M0 0 L1e 2", "M0 0 A2 2 0 2 1 4 4", "M0 0z1", "M0 0 L1e999 0" };
    for (invalid) |path| {
        var output: Writer.Allocating = .init(std.testing.allocator);
        defer output.deinit();
        if (write(&output.writer, path)) |_| return error.ExpectedInvalidSvg else |_| {}
    }
}
