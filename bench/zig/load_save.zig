//! Native core benchmark without JS: load + save a PDF N times.
//! zig build bench -- <file.pdf> [iterations]
//! zig build bench -- --text   (text layout + drawing)
//! zig build bench -- --png <file.png>
const std = @import("std");
const pdf = @import("pdf");

pub fn main(init: std.process.Init) !void {
    const allocator = std.heap.c_allocator;
    const args = try init.minimal.args.toSlice(init.arena.allocator());
    const path = args[1];
    if (std.mem.eql(u8, path, "--text")) return text(allocator, init.io);
    if (std.mem.eql(u8, path, "--png")) return png(allocator, init.io, args[2]);
    const iterations = if (args.len > 2) try std.fmt.parseInt(usize, args[2], 10) else 5;
    const io = init.io;
    const bytes = try std.Io.Dir.cwd().readFileAlloc(io, path, allocator, .unlimited);
    defer allocator.free(bytes);
    for (0..iterations) |_| {
        const t0 = std.Io.Clock.awake.now(io);
        var document = try pdf.Document.load(allocator, bytes);
        defer document.deinit();
        const t1 = std.Io.Clock.awake.now(io);
        const output = try document.save(allocator);
        defer allocator.free(output);
        const t2 = std.Io.Clock.awake.now(io);
        std.debug.print("load {d:.1} ms  save {d:.1} ms  out {d}\n", .{ ms(t0, t1), ms(t1, t2), output.len });
    }
}

fn ms(a: std.Io.Timestamp, b: std.Io.Timestamp) f64 {
    return @as(f64, @floatFromInt(a.durationTo(b).nanoseconds)) / 1e6;
}

/// `--text`: 100 pages of wrapped Helvetica text, then save.
fn text(allocator: std.mem.Allocator, io: std.Io) !void {
    const lorem = comptime block: {
        var repeated: []const u8 = "";
        for (0..12) |_| repeated = repeated ++ "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. ";
        break :block repeated;
    };
    for (0..5) |_| {
        const t0 = std.Io.Clock.awake.now(io);
        var document = pdf.Document.init(allocator);
        defer document.deinit();
        for (0..100) |index| {
            const page = try document.insertPage(@intCast(index), 595.28, 841.89);
            try document.drawText(page, lorem, .{ .x = 40, .y = 750, .size = 10, .max_width = 520, .line_height = 13 });
        }
        const t1 = std.Io.Clock.awake.now(io);
        const output = try document.save(allocator);
        defer allocator.free(output);
        const t2 = std.Io.Clock.awake.now(io);
        std.debug.print("draw {d:.2} ms  save {d:.2} ms  out {d}\n", .{ ms(t0, t1), ms(t1, t2), output.len });
    }
}

/// `--png <file.png>`: decode and re-encode a PNG for embedding.
fn png(allocator: std.mem.Allocator, io: std.Io, path: []const u8) !void {
    const bytes = try std.Io.Dir.cwd().readFileAlloc(io, path, allocator, .unlimited);
    defer allocator.free(bytes);
    for (0..5) |_| {
        const t0 = std.Io.Clock.awake.now(io);
        const image = try pdf.image_codec.png(allocator, bytes);
        defer image.deinit(allocator);
        const t1 = std.Io.Clock.awake.now(io);
        std.debug.print("png {d:.2} ms  {d}x{d} data {d} alpha {d}\n", .{ ms(t0, t1), image.width, image.height, image.data.len, if (image.alpha) |alpha| alpha.len else 0 });
    }
}
