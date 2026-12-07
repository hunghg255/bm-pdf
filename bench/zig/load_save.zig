//! Native core benchmark without JS: load + save a PDF N times.
//! zig build bench -- <file.pdf> [iterations]
//! zig build bench -- --text   (text layout + drawing)
//! zig build bench -- --png <file.png>
//! zig build bench -- --shapes  (rectangles, ellipses and lines)
const std = @import("std");
const pdf = @import("pdf");

pub fn main(init: std.process.Init) !void {
    const allocator = std.heap.c_allocator;
    const args = try init.minimal.args.toSlice(init.arena.allocator());
    const path = args[1];
    if (std.mem.eql(u8, path, "--text")) return text(allocator, init.io);
    if (std.mem.eql(u8, path, "--png")) return png(allocator, init.io, args[2]);
    if (std.mem.eql(u8, path, "--shapes")) return shapes(allocator, init.io);
    if (std.mem.eql(u8, path, "--copy")) return copy(allocator, init.io, args[2]);
    if (std.mem.eql(u8, path, "--parse")) return parse(allocator, init.io, args[2]);
    if (std.mem.eql(u8, path, "--context-copy")) return contextCopy(allocator, init.io, args[2]);
    if (std.mem.eql(u8, path, "--flatten")) return flatten(allocator, init.io, args[2]);
    if (std.mem.eql(u8, path, "--fields")) return fields(allocator, init.io, args[2]);
    const iterations = if (args.len > 2) try std.fmt.parseInt(usize, args[2], 10) else 5;
    const io = init.io;
    const bytes = try std.Io.Dir.cwd().readFileAlloc(io, path, allocator, .unlimited);
    defer allocator.free(bytes);
    for (0..iterations) |_| {
        const t0 = std.Io.Clock.awake.now(io);
        var document = try pdf.Document.load(allocator, bytes);
        const t1 = std.Io.Clock.awake.now(io);
        const output = try document.save(allocator);
        const t2 = std.Io.Clock.awake.now(io);
        allocator.free(output);
        document.deinit();
        const t3 = std.Io.Clock.awake.now(io);
        std.debug.print("load {d:.1} ms  save {d:.1} ms  free {d:.1} ms  out {d}\n", .{ ms(t0, t1), ms(t1, t2), ms(t2, t3), output.len });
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
    for (0..300) |iteration| {
        const t0 = std.Io.Clock.awake.now(io);
        var document = pdf.Document.init(allocator);
        defer document.deinit();
        var pages: [100]u32 = undefined;
        for (&pages, 0..) |*page, index| page.* = try document.insertPage(@intCast(index), 595.28, 841.89);
        const ta = std.Io.Clock.awake.now(io);
        for (pages) |page| try document.drawText(page, lorem, .{ .x = 40, .y = 750, .size = 10, .max_width = 520, .line_height = 13 });
        const tb = std.Io.Clock.awake.now(io);
        if (iteration % 60 == 59) std.debug.print("pages {d:.3} ms  text {d:.3} ms\n", .{ ms(t0, ta), ms(ta, tb) });
        const t1 = std.Io.Clock.awake.now(io);
        const output = try document.save(allocator);
        defer allocator.free(output);
        const t2 = std.Io.Clock.awake.now(io);
        if (iteration % 60 == 59) std.debug.print("draw {d:.2} ms  save {d:.2} ms  out {d}\n", .{ ms(t0, t1), ms(t1, t2), output.len });
    }
}

/// `--shapes`: 50 pages x 100 rectangles, ellipses and lines, then save.
fn shapes(allocator: std.mem.Allocator, io: std.Io) !void {
    for (0..300) |iteration| {
        const t0 = std.Io.Clock.awake.now(io);
        var document = pdf.Document.init(allocator);
        defer document.deinit();
        for (0..50) |index| {
            const page = try document.insertPage(@intCast(index), 595.28, 841.89);
            for (0..100) |i| {
                const f: f64 = @floatFromInt(i);
                try document.drawRectangle(page, .{ .x = @floatFromInt((i * 37) % 550), .y = @floatFromInt((i * 53) % 780), .width = 20, .height = 10, .color = .{ .red = f / 100, .green = 0.2, .blue = 0.5 }, .border_width = 1, .border_color = .{} });
                try document.drawEllipse(page, .{ .x = @floatFromInt((i * 41) % 550), .y = @floatFromInt((i * 29) % 780), .width = 8, .height = 5, .color = .{ .red = 0.1, .green = f / 100, .blue = 0.3 }, .opacity = 0.5 });
                try document.drawLine(page, .{ .start = .{ .x = 0, .y = f * 7 }, .end = .{ .x = 600, .y = 790 - f * 7 }, .thickness = 0.5, .color = .{ .red = 0.4, .green = 0.4, .blue = 0.4 } });
            }
        }
        const t1 = std.Io.Clock.awake.now(io);
        const output = try document.save(allocator);
        defer allocator.free(output);
        const t2 = std.Io.Clock.awake.now(io);
        if (iteration % 60 == 59) std.debug.print("draw {d:.2} ms  save {d:.2} ms  out {d}\n", .{ ms(t0, t1), ms(t1, t2), output.len });
    }
}

/// `--copy <file.pdf>`: copy every page three times into a new document, then save.
fn copy(allocator: std.mem.Allocator, io: std.Io, path: []const u8) !void {
    const bytes = try std.Io.Dir.cwd().readFileAlloc(io, path, allocator, .unlimited);
    defer allocator.free(bytes);
    for (0..10) |_| {
        const t0 = std.Io.Clock.awake.now(io);
        var source = try pdf.Document.load(allocator, bytes);
        defer source.deinit();
        var document = pdf.Document.init(allocator);
        defer document.deinit();
        const count = source.pages.items.len;
        const indices = try allocator.alloc(u32, count);
        defer allocator.free(indices);
        for (indices, 0..) |*index, value| index.* = @intCast(value);
        const t1 = std.Io.Clock.awake.now(io);
        for (0..3) |_| {
            const ids = try document.copyPagesVersioned(&source, indices, 1, allocator);
            defer allocator.free(ids);
            for (ids) |id| try document.insertExistingPage(@intCast(document.pages.items.len), id);
        }
        const t2 = std.Io.Clock.awake.now(io);
        const output = try document.save(pdf.huge_pages.allocator);
        defer pdf.huge_pages.allocator.free(output);
        const t3 = std.Io.Clock.awake.now(io);
        std.debug.print("load {d:.2} ms  copy {d:.2} ms  save {d:.2} ms  out {d}\n", .{ ms(t0, t1), ms(t1, t2), ms(t2, t3), output.len });
    }
}

/// `--parse <file.pdf>`: load, then read every object once (the lazy
/// parse that copying pays for), 20 times.
fn parse(allocator: std.mem.Allocator, io: std.Io, path: []const u8) !void {
    const bytes = try std.Io.Dir.cwd().readFileAlloc(io, path, allocator, .unlimited);
    defer allocator.free(bytes);
    var best: f64 = std.math.inf(f64);
    for (0..20) |_| {
        var document = try pdf.Document.load(allocator, bytes);
        defer document.deinit();
        const source = document.source.?;
        var ids: std.ArrayList(pdf.parser.Ref) = .empty;
        defer ids.deinit(allocator);
        var entries = source.entries.iterator();
        while (entries.next()) |entry| if (entry.value_ptr.active and entry.value_ptr.value == null) try ids.append(allocator, .{ .id = entry.key_ptr.*, .generation = entry.value_ptr.generation });
        const t0 = std.Io.Clock.awake.now(io);
        for (ids.items) |reference| _ = source.resolve(reference, 0) catch {};
        const t1 = std.Io.Clock.awake.now(io);
        best = @min(best, ms(t0, t1));
    }
    std.debug.print("parse every object: best {d:.2} ms\n", .{best});
}

/// `--context-copy <file.pdf>`: PDFObjectCopier's engine work: every page
/// read as JS reads it, then copied with copyContextPage, 20 times.
fn contextCopy(allocator: std.mem.Allocator, io: std.Io, path: []const u8) !void {
    const bytes = try std.Io.Dir.cwd().readFileAlloc(io, path, allocator, .unlimited);
    defer allocator.free(bytes);
    var best: f64 = std.math.inf(f64);
    var output: std.ArrayList(u8) = .empty;
    defer output.deinit(allocator);
    for (0..20) |_| {
        var source = try pdf.Document.load(allocator, bytes);
        defer source.deinit();
        var document = pdf.Document.init(allocator);
        defer document.deinit();
        try document.setContextCopySource(1, &source);
        const t0 = std.Io.Clock.awake.now(io);
        for (source.pages.items) |page| {
            const reference = page.reference.?;
            try source.packLentObjectInto(allocator, &output, reference, false);
            _ = try document.copyContextPage(allocator, &output, 1, reference, true, 1);
        }
        const t1 = std.Io.Clock.awake.now(io);
        best = @min(best, ms(t0, t1));
    }
    std.debug.print("context copy of every page: best {d:.2} ms\n", .{best});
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

/// `--flatten <file.pdf>`: list the form's fields, flatten it, then save.
fn flatten(allocator: std.mem.Allocator, io: std.Io, path: []const u8) !void {
    const bytes = try std.Io.Dir.cwd().readFileAlloc(io, path, allocator, .unlimited);
    defer allocator.free(bytes);
    for (0..200) |iteration| {
        const t0 = std.Io.Clock.awake.now(io);
        var document = try pdf.Document.load(allocator, bytes);
        defer document.deinit();
        const t1 = std.Io.Clock.awake.now(io);
        var arena = std.heap.ArenaAllocator.init(allocator);
        defer arena.deinit();
        _ = try document.formFields(arena.allocator());
        try document.flattenForm();
        const t2 = std.Io.Clock.awake.now(io);
        const output = try document.save(allocator);
        defer allocator.free(output);
        const t3 = std.Io.Clock.awake.now(io);
        if (iteration % 50 == 49) std.debug.print("load {d:.3} ms  flatten {d:.3} ms  save {d:.3} ms  out {d}\n", .{ ms(t0, t1), ms(t1, t2), ms(t2, t3), output.len });
    }
}

/// `--fields <file.pdf>`: load, list the form's fields, then save.
fn fields(allocator: std.mem.Allocator, io: std.Io, path: []const u8) !void {
    const bytes = try std.Io.Dir.cwd().readFileAlloc(io, path, allocator, .unlimited);
    defer allocator.free(bytes);
    for (0..200) |iteration| {
        const t0 = std.Io.Clock.awake.now(io);
        var document = try pdf.Document.load(allocator, bytes);
        defer document.deinit();
        const t1 = std.Io.Clock.awake.now(io);
        var arena = std.heap.ArenaAllocator.init(allocator);
        defer arena.deinit();
        const listed = try document.formFields(arena.allocator());
        const ta = std.Io.Clock.awake.now(io);
        var filled: usize = 0;
        for (listed) |field| if (field.kind == .Text and field.widget_count > 0) {
            const layouts = try arena.allocator().alloc(pdf.text_appearance.Layout, field.widget_count);
            @memset(layouts, .{ .font = 0, .font_name = "Helvetica", .font_size = 12, .line_height = 14, .lines = &.{.{ .encoded = "42656E63686D61726B2076616C7565", .x = 2, .y = 4, .height = 12 }} });
            document.editForm(.{ .action = .text, .reference = field.reference, .text = "Benchmark value" }) catch continue;
            try document.updateTextAppearances(field.reference, layouts);
            filled += 1;
        };
        const t2 = std.Io.Clock.awake.now(io);
        if (iteration % 50 == 49) std.debug.print("fill {d} fields {d:.3} ms  ", .{ filled, ms(ta, t2) });
        const output = try document.save(allocator);
        defer allocator.free(output);
        const t3 = std.Io.Clock.awake.now(io);
        if (iteration % 50 == 49) std.debug.print("load {d:.3} ms  fields {d:.3} ms ({d})  save {d:.3} ms  out {d}\n", .{ ms(t0, t1), ms(t1, t2), listed.len, ms(t2, t3), output.len });
    }
}
