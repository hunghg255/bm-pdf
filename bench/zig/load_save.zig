//! Native core benchmark without JS: load + save a PDF N times.
//! zig build bench -- <file.pdf> [iterations]
const std = @import("std");
const pdf = @import("pdf");

pub fn main(init: std.process.Init) !void {
    const allocator = std.heap.c_allocator;
    const args = try init.minimal.args.toSlice(init.arena.allocator());
    const path = args[1];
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
