const std = @import("std");
const Allocator = std.mem.Allocator;

pub const HeaderVersion = struct { major: []const u8 = "1", minor: []const u8 = "7" };

pub fn readVersion(bytes: []const u8) !HeaderVersion {
    if (!std.mem.startsWith(u8, bytes, "%PDF-")) return error.InvalidPdfHeader;
    var end: usize = 5;
    while (end < bytes.len and std.ascii.isDigit(bytes[end])) : (end += 1) {}
    if (end == 5 or end >= bytes.len or bytes[end] != '.') return error.InvalidPdfHeader;
    const major = bytes[5..end];
    const start = end + 1;
    end = start;
    while (end < bytes.len and std.ascii.isDigit(bytes[end])) : (end += 1) {}
    if (end == start) return error.InvalidPdfHeader;
    return .{ .major = major, .minor = bytes[start..end] };
}

pub const Kind = enum { Header, Trailer, Range, ObjectOffset, EntryLive, EntryFree };

pub fn format(allocator: Allocator, kind: Kind, first: []const u16, second: []const u16) ![]u16 {
    var output: std.ArrayList(u16) = .empty;
    errdefer output.deinit(allocator);
    switch (kind) {
        .Header => {
            try ascii(allocator, &output, "%PDF-");
            try output.appendSlice(allocator, first);
            try output.append(allocator, '.');
            try output.appendSlice(allocator, second);
            try output.appendSlice(allocator, &.{ 10, 37, 129, 129, 129, 129 });
        },
        .Trailer => {
            try ascii(allocator, &output, "startxref\n");
            try output.appendSlice(allocator, first);
            try ascii(allocator, &output, "\n%%EOF");
        },
        .Range, .ObjectOffset => {
            try output.appendSlice(allocator, first);
            try output.append(allocator, ' ');
            try output.appendSlice(allocator, second);
            try output.append(allocator, if (kind == .Range) 10 else 32);
        },
        .EntryLive, .EntryFree => {
            try padded(allocator, &output, first, 10);
            try output.append(allocator, ' ');
            try padded(allocator, &output, second, 5);
            try output.appendSlice(allocator, if (kind == .EntryFree) &.{ 32, 102, 32, 10 } else &.{ 32, 110, 32, 10 });
        },
    }
    return output.toOwnedSlice(allocator);
}

fn ascii(allocator: Allocator, output: *std.ArrayList(u16), text: []const u8) !void {
    for (text) |byte| try output.append(allocator, byte);
}

fn padded(allocator: Allocator, output: *std.ArrayList(u16), text: []const u16, minimum: usize) !void {
    if (text.len < minimum) for (0..minimum - text.len) |_| {
        try output.append(allocator, '0');
    };
    try output.appendSlice(allocator, text);
}

test "document formats retain raw UTF16 and release every failed allocation" {
    var failing = std.testing.FailingAllocator.init(std.testing.allocator, .{ .resize_fail_index = 0 });
    try std.testing.checkAllAllocationFailures(failing.allocator(), exerciseFormats, .{});
}

fn exerciseFormats(allocator: Allocator) !void {
    const header = try format(allocator, .Header, &.{'1'}, &.{ 0xd800, 0x101 });
    defer allocator.free(header);
    try std.testing.expectEqualSlices(u16, &.{ 37, 80, 68, 70, 45, 49, 46, 0xd800, 0x101, 10, 37, 129, 129, 129, 129 }, header);
    const trailer = try format(allocator, .Trailer, &.{ '1', '2' }, &.{});
    defer allocator.free(trailer);
    try std.testing.expectEqual(@as(usize, 18), trailer.len);
    const range = try format(allocator, .Range, &.{'7'}, &.{'2'});
    defer allocator.free(range);
    try std.testing.expectEqualSlices(u16, &.{ 55, 32, 50, 10 }, range);
    for ([_]Kind{ .EntryLive, .EntryFree }) |kind| {
        const entry = try format(allocator, kind, &.{'5'}, &.{'3'});
        defer allocator.free(entry);
        try std.testing.expectEqual(@as(usize, 20), entry.len);
        try std.testing.expectEqual(@as(u16, if (kind == .EntryLive) 'n' else 'f'), entry[17]);
    }
}

test "header versions retain source bytes and reject incomplete numeric versions" {
    const version = try readVersion("%PDF-01.004\r\n%");
    try std.testing.expectEqualStrings("01", version.major);
    try std.testing.expectEqualStrings("004", version.minor);
    for ([_][]const u8{ "%PDF-", "%PDF-a.7", "%PDF-1.", "%PDF-1", "junk%PDF-1.7" }) |bytes| try std.testing.expectError(error.InvalidPdfHeader, readVersion(bytes));
}
