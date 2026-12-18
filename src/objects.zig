const std = @import("std");
const builtin = @import("builtin");
const Allocator = std.mem.Allocator;

pub const Ref = struct { id: u32, generation: u16 = 0 };
/// Hashing for `Ref` keys: one multiply instead of wyhash over the bytes.
pub const RefContext = struct {
    pub fn hash(_: RefContext, key: Ref) u64 {
        const product = ((@as(u64, key.generation) << 32) | key.id) *% 0x9E3779B97F4A7C15;
        return product ^ (product >> 29);
    }
    pub fn eql(_: RefContext, a: Ref, b: Ref) bool {
        return a.id == b.id and a.generation == b.generation;
    }
};
pub fn RefMap(comptime V: type) type {
    return std.HashMapUnmanaged(Ref, V, RefContext, std.hash_map.default_max_load_percentage);
}
pub const StringFormat = struct { literal: bool, raw: []const u8 };
pub const StringFormats = struct {
    own: std.AutoHashMapUnmanaged(usize, StringFormat) = .empty,
    context: ?*const anyopaque = null,
    lookup: ?*const fn (*const anyopaque, usize) ?StringFormat = null,

    pub fn get(self: *const StringFormats, key: usize) ?StringFormat {
        if (self.own.get(key)) |value| return value;
        if (self.lookup) |function| return function(self.context.?, key);
        return null;
    }
};
pub const Entry = struct { key: []const u8, value: Object };
pub const Object = union(enum) {
    null,
    boolean: bool,
    integer: i64,
    real: f64,
    name: []const u8,
    string: []const u8,
    reference: Ref,
    array: []Object,
    dictionary: []Entry,
    stream: struct { dictionary: []Entry, data: []const u8 },

    pub fn get(self: Object, key: []const u8) ?Object {
        const entries = switch (self) {
            .dictionary => |entries| entries,
            .stream => |stream| stream.dictionary,
            else => return null,
        };
        for (entries) |entry| if (keyEql(entry.key, key)) return entry.value;
        return null;
    }

    pub fn number(self: Object) !f64 {
        return switch (self) {
            .integer => |value| @floatFromInt(value),
            .real => |value| value,
            else => error.ExpectedNumber,
        };
    }

    pub fn unsigned(self: Object) !usize {
        if (self != .integer or self.integer < 0) return error.ExpectedUnsignedInteger;
        return std.math.cast(usize, self.integer) orelse error.IntegerOverflow;
    }

    pub fn write(self: Object, writer: *std.Io.Writer) anyerror!void {
        return self.writeWithStringFormats(writer, null);
    }

    pub fn writeWithStringFormats(self: Object, writer: *std.Io.Writer, formats: ?*const StringFormats) anyerror!void {
        switch (self) {
            .null => try put(writer, "null"),
            .boolean => |value| try put(writer, if (value) "true" else "false"),
            .integer => |value| try writeInteger(writer, value),
            .real => |value| try @import("number_format.zig").write(writer, value),
            .name => |value| try writeName(writer, value),
            .string => |value| {
                if (formats) |styles| if (styles.get(@intFromPtr(value.ptr))) |style| {
                    try writer.writeByte(if (style.literal) '(' else '<');
                    try writer.writeAll(style.raw);
                    try writer.writeByte(if (style.literal) ')' else '>');
                    return;
                };
                try writer.writeByte('<');
                for (value) |byte| try writer.writeAll(&.{ "0123456789ABCDEF"[byte >> 4], "0123456789ABCDEF"[byte & 15] });
                try writer.writeByte('>');
            },
            .reference => |reference| try writeReference(writer, reference),
            .array => |values| {
                try writer.writeByte('[');
                for (values) |value| {
                    try value.writeWithStringFormats(writer, formats);
                    try writer.writeByte(' ');
                }
                try writer.writeByte(']');
            },
            .dictionary => |entries| try writeDictionary(writer, entries, null, formats),
            .stream => |stream| {
                try writeDictionary(writer, stream.dictionary, stream.data.len, formats);
                try writer.writeAll("\nstream\n");
                try writeBulk(writer, stream.data);
                try writer.writeAll("\nendstream");
            },
        }
    }
};

/// `id generation R`.
pub fn writeReference(writer: *std.Io.Writer, reference: Ref) !void {
    try writeInteger(writer, reference.id);
    if (reference.generation == 0) return put(writer, " 0 R");
    try writer.writeByte(' ');
    try writeInteger(writer, reference.generation);
    try put(writer, " R");
}

const name_escapes = blk: {
    @setEvalBranchQuota(20000);
    var table: [256]bool = @splat(false);
    for (0..256) |byte| table[byte] = byte < 33 or byte > 126 or std.mem.indexOfScalar(u8, "()<>[]{}/%#", byte) != null;
    break :blk table;
};

fn writeName(writer: *std.Io.Writer, name: []const u8) !void {
    try writer.writeByte('/');
    try writeNameBody(writer, name);
}

fn writeNameBody(writer: *std.Io.Writer, name: []const u8) !void {
    var start: usize = 0;
    for (name, 0..) |byte, index| if (name_escapes[byte]) {
        try put(writer, name[start..index]);
        try writer.print("#{X:0>2}", .{byte});
        start = index + 1;
    };
    try put(writer, name[start..]);
}

/// writeAll for the short pieces objects are made of, without a call to
/// memcpy when they fit the buffer.
inline fn put(writer: *std.Io.Writer, bytes: []const u8) !void {
    const length = bytes.len;
    if (length > 16 or writer.end + length > writer.buffer.len) return writer.writeAll(bytes);
    const target = writer.buffer[writer.end..].ptr;
    const source = bytes.ptr;
    // Two overlapping loads and stores cover any length in each range.
    if (length >= 8) {
        const head = std.mem.readInt(u64, source[0..8], .little);
        const tail = std.mem.readInt(u64, source[length - 8 ..][0..8], .little);
        std.mem.writeInt(u64, target[0..8], head, .little);
        std.mem.writeInt(u64, target[length - 8 ..][0..8], tail, .little);
    } else if (length >= 4) {
        const head = std.mem.readInt(u32, source[0..4], .little);
        const tail = std.mem.readInt(u32, source[length - 4 ..][0..4], .little);
        std.mem.writeInt(u32, target[0..4], head, .little);
        std.mem.writeInt(u32, target[length - 4 ..][0..4], tail, .little);
    } else if (length > 0) {
        target[0] = source[0];
        target[length / 2] = source[length / 2];
        target[length - 1] = source[length - 1];
    }
    writer.end += length;
}

fn writeDictionary(writer: *std.Io.Writer, entries: []const Entry, length: ?usize, formats: ?*const StringFormats) anyerror!void {
    try put(writer, "<<");
    for (entries) |entry| {
        if (length != null and isName(entry.key, "Length")) continue;
        try put(writer, " /");
        try writeNameBody(writer, entry.key);
        try writer.writeByte(' ');
        try entry.value.writeWithStringFormats(writer, formats);
    }
    if (length) |value| {
        try put(writer, " /Length ");
        try writeInteger(writer, @intCast(value));
    }
    try put(writer, " >>");
}

const composite_specials = blk: {
    var table: [256]bool = @splat(false);
    for ("[]<>(%") |byte| table[byte] = true;
    break :blk table;
};

/// Each byte's hex digit value; 255 for anything else.
const hex_values = blk: {
    var table: [256]u8 = @splat(255);
    for ("0123456789", 0..) |byte, value| table[byte] = value;
    for ("abcdef", 10..) |byte, value| table[byte] = value;
    for ("ABCDEF", 10..) |byte, value| table[byte] = value;
    break :blk table;
};

const byte_classes = blk: {
    var table: [256]u8 = @splat(0);
    for ([_]u8{ 0, 9, 10, 12, 13, 32 }) |byte| table[byte] = 3;
    for ("()<>[]{}/%") |byte| table[byte] = 2;
    break :blk table;
};

/// "Type", as a little-endian word.
const type_key = std.mem.readInt(u32, "Type", .little);

/// Where a name stops being a plain slice of the text: at a delimiter or
/// a `#` escape.
const name_stops = blk: {
    var table: [256]bool = @splat(false);
    for (0..256) |byte| table[byte] = byte_classes[byte] != 0;
    table['#'] = true;
    break :blk table;
};

const powers_of_ten = blk: {
    var table: [23]f64 = undefined;
    var power: f64 = 1;
    for (&table) |*entry| {
        entry.* = power;
        power *= 10;
    }
    break :blk table;
};

/// The common PDF numbers (an optional sign, up to 18 digits, at most one
/// point) without std's general parsers; null for anything else, which the
/// caller parses as before. A real whose digits fit in 2^53 with at most 22
/// after the point is one correctly rounded division of two exact values,
/// so it equals what `parseFloat` returns.
fn fastNumber(text: []const u8) ?union(enum) { integer: i64, real: f64 } {
    var index: usize = 0;
    var negative = false;
    if (text.len > 0 and (text[0] == '-' or text[0] == '+')) {
        negative = text[0] == '-';
        index = 1;
    }
    if (text.len - index == 0 or text.len - index > 19) return null;
    var mantissa: u64 = 0;
    var digits: usize = 0;
    var point: ?usize = null;
    while (index < text.len) : (index += 1) {
        const byte = text[index];
        if (byte >= '0' and byte <= '9') {
            mantissa = mantissa * 10 + (byte - '0');
            digits += 1;
        } else if (byte == '.' and point == null) {
            point = digits;
        } else return null;
    }
    if (digits == 0 or digits > 18) return null;
    if (point) |at| {
        const decimals = digits - at;
        if (mantissa > (1 << 53) or decimals >= powers_of_ten.len) return null;
        const magnitude = @as(f64, @floatFromInt(mantissa)) / powers_of_ten[decimals];
        return .{ .real = if (negative) -magnitude else magnitude };
    }
    const magnitude: i64 = @intCast(mantissa);
    return .{ .integer = if (negative) -magnitude else magnitude };
}

test "plain integers read in one pass parse as the general reader does" {
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    const Case = struct { text: []const u8, expected: Object, count: usize = 3 };
    const cases = [_]Case{
        .{ .text = "[0 007 12]", .expected = .{ .integer = 12 } },
        .{ .text = "[1 12 0 R]", .expected = .{ .reference = .{ .id = 12 } }, .count = 2 },
        .{ .text = "[1 4294967295 3 R]", .expected = .{ .reference = .{ .id = 4294967295, .generation = 3 } }, .count = 2 },
        .{ .text = "[1 4294967296 7]", .expected = .{ .integer = 7 }, .count = 3 },
        .{ .text = "[1 999999999999999999]", .expected = .{ .integer = 999999999999999999 }, .count = 2 },
        .{ .text = "[1 9999999999999999999]", .expected = .{ .real = 1e19 }, .count = 2 },
        .{ .text = "[1 12.5]", .expected = .{ .real = 12.5 }, .count = 2 },
        .{ .text = "[1 5/Name]", .expected = .{ .name = "Name" } },
        .{ .text = "[1 5]", .expected = .{ .integer = 5 }, .count = 2 },
    };
    for (cases) |case| {
        var parser = Parser{ .allocator = arena.allocator(), .data = case.text };
        const value = try parser.value(0);
        try std.testing.expectEqual(case.count, value.array.len);
        const last = value.array[value.array.len - 1];
        try std.testing.expectEqualDeep(case.expected, last);
    }
    var parser = Parser{ .allocator = arena.allocator(), .data = "12" };
    try std.testing.expectEqual(@as(i64, 12), (try parser.value(0)).integer);
}

test "fast number parsing matches std's parsers" {
    const cases = [_][]const u8{ "0", "-0", "+7", "42", "-42", "999999999999999999", "1.5", "-.5", ".25", "3.", "-3.", "0.1", "612.000", "1.23456789012345678", "0.000000000000000000001", "123456789.123456789", "+.0", "9007199254740993.5", "1e5", "1.2.3", "-", ".", "", "12a", "--1", "1234567890123456789" };
    for (cases) |text| {
        const fast = fastNumber(text) orelse continue;
        switch (fast) {
            .integer => |integer| try std.testing.expectEqual(try std.fmt.parseInt(i64, text, 10), integer),
            .real => |real| {
                const expected = try std.fmt.parseFloat(f64, text);
                try std.testing.expectEqual(@as(u64, @bitCast(expected)), @as(u64, @bitCast(real)));
            },
        }
    }
    try std.testing.expect(fastNumber("1e5") == null);
    try std.testing.expect(fastNumber("1.2.3") == null);
    try std.testing.expect(fastNumber(".") == null);
    try std.testing.expect(fastNumber("1234567890123456789") == null);
    var state: u64 = 12345;
    var buffer: [40]u8 = undefined;
    for (0..20000) |_| {
        state = state *% 6364136223846793005 +% 1442695040888963407;
        const whole = (state >> 20) % 100000000;
        const fraction = (state >> 8) % 1000000;
        const width: usize = @intCast((state >> 50) % 7);
        const text = std.fmt.bufPrint(&buffer, "{s}{d}.{d:0>[3]}", .{ if (state & 1 == 0) "-" else "", whole, fraction % std.math.pow(u64, 10, width), width }) catch unreachable;
        const fast = fastNumber(text) orelse continue;
        const expected = try std.fmt.parseFloat(f64, text);
        try std.testing.expectEqual(@as(u64, @bitCast(expected)), @as(u64, @bitCast(fast.real)));
    }
}

/// writeAll for large pieces of a saved file (stream data): on x86_64,
/// into an output larger than a core's cache, copied with non-temporal
/// stores, which write memory without first reading each line into the
/// cache. Such a file cannot stay cached anyway, and caching it evicts the
/// data being read. (Smaller outputs are written the usual way: they can
/// still be in the cache when they are read.)
pub fn writeBulk(writer: *std.Io.Writer, bytes: []const u8) std.Io.Writer.Error!void {
    if (comptime !bulk_stores) return writer.writeAll(bytes);
    if (bytes.len < bulk_threshold or writer.buffer.len < bulk_output or writer.buffer.len - writer.end < bytes.len) return writer.writeAll(bytes);
    streamingCopy(writer.buffer[writer.end..][0..bytes.len], bytes);
    writer.end += bytes.len;
}

// (The LLVM backend's assembler: release builds.)
const bulk_stores = builtin.cpu.arch == .x86_64 and builtin.zig_backend == .stage2_llvm;
const bulk_threshold = 16 * 1024;
const bulk_output = 512 * 1024;

/// `@memcpy(target, source)` with 16-byte non-temporal stores (SSE2, part
/// of every x86_64) for the aligned middle of `target`.
fn streamingCopy(target: []u8, source: []const u8) void {
    const length = target.len;
    const head = @min(length, (16 - (@intFromPtr(target.ptr) & 15)) & 15);
    @memcpy(target[0..head], source[0..head]);
    var at = head;
    while (length - at >= 64) : (at += 64) {
        inline for (0..4) |part| {
            const value: @Vector(16, u8) = source[at + part * 16 ..][0..16].*;
            const address: *@Vector(16, u8) = @ptrCast(@alignCast(target[at + part * 16 ..].ptr));
            asm volatile ("movntdq %[value], (%[address])"
                :
                : [value] "x" (value),
                  [address] "r" (address),
                : .{ .memory = true });
        }
    }
    // Later stores (and readers on other threads) see these first.
    asm volatile ("sfence" ::: .{ .memory = true });
    @memcpy(target[at..], source[at..]);
}

test "bulk writes copy every byte, whatever the alignment" {
    var source: [bulk_threshold * 2 + 77]u8 = undefined;
    for (&source, 0..) |*byte, index| byte.* = @truncate(index *% 131 +% 7);
    const buffer = try std.testing.allocator.alloc(u8, bulk_output);
    defer std.testing.allocator.free(buffer);
    for ([_]usize{ 0, 1, 15, 16, 33 }) |offset| {
        for ([_]usize{ bulk_threshold - 1, bulk_threshold, bulk_threshold + 63, source.len }) |length| {
            @memset(buffer, 0xaa);
            var writer = std.Io.Writer.fixed(buffer);
            writer.end = offset;
            try writeBulk(&writer, source[0..length]);
            try std.testing.expectEqual(offset + length, writer.end);
            try std.testing.expectEqualSlices(u8, source[0..length], buffer[offset..][0..length]);
            for (buffer[offset + length ..][0..64]) |byte| try std.testing.expectEqual(@as(u8, 0xaa), byte);
        }
    }
}

pub fn writeInteger(writer: *std.Io.Writer, value: i64) std.Io.Writer.Error!void {
    // Room for 19 digits and a sign: written straight into the buffer.
    if (writer.buffer.len - writer.end < 20) {
        var spare: [20]u8 = undefined;
        var fixed = std.Io.Writer.fixed(&spare);
        writeInteger(&fixed, value) catch unreachable;
        return writer.writeAll(fixed.buffered());
    }
    const target = writer.buffer[writer.end..][0..20];
    var rest: u64 = @abs(value);
    var count: usize = 1;
    if (rest >= 10) {
        count = 2;
        if (rest >= 100) {
            count = 3;
            if (rest >= 1000) {
                count = 4;
                var scale: u64 = rest / 10000;
                while (scale != 0) : (scale /= 10) count += 1;
            }
        }
    }
    const sign: usize = @intFromBool(value < 0);
    target[0] = '-';
    var at = count + sign;
    while (rest >= 100) {
        at -= 2;
        target[at..][0..2].* = digit_pairs[@intCast((rest % 100) * 2)..][0..2].*;
        rest /= 100;
    }
    if (rest >= 10) {
        target[at - 2 ..][0..2].* = digit_pairs[@intCast(rest * 2)..][0..2].*;
    } else target[at - 1] = '0' + @as(u8, @intCast(rest));
    writer.end += count + sign;
}

const digit_pairs: *const [200]u8 = block: {
    var table: [200]u8 = undefined;
    for (0..100) |pair| {
        table[pair * 2] = '0' + pair / 10;
        table[pair * 2 + 1] = '0' + pair % 10;
    }
    const result = table;
    break :block &result;
};

pub inline fn whitespace(byte: u8) bool {
    return byte_classes[byte] == 3;
}

pub inline fn delimiter(byte: u8) bool {
    return byte_classes[byte] != 0;
}

/// Holds the scratch stacks below, which keep up to `scratch_kept` bytes
/// between parses.
const scratch_allocator = std.heap.page_allocator;
const scratch_kept = 256 * 1024;

/// A per-thread stack of the items of the arrays or dictionaries being
/// parsed: each one's items are pushed above those of the containers it is
/// nested in, then copied out in one exact allocation. Growing a list per
/// container instead costs several allocations each (in an arena, the
/// outgrown ones are not reused), and safe builds fill every one.
fn Scratch(comptime T: type) type {
    return struct {
        threadlocal var stack: std.ArrayList(T) = .empty;

        /// Pops the items above `base`; once the stack is empty, frees it if
        /// an unusually large container grew it past `scratch_kept`.
        fn release(base: usize) void {
            stack.items.len = base;
            if (base == 0 and stack.capacity * @sizeOf(T) > scratch_kept) stack.clearAndFree(scratch_allocator);
        }

        /// Appends `item`: the common case, with room, inline (small builds
        /// call ArrayList.append for each array item and dictionary entry).
        inline fn push(item: T) Allocator.Error!void {
            if (stack.items.len < stack.capacity) {
                stack.items.len += 1;
                stack.items[stack.items.len - 1] = item;
            } else try stack.append(scratch_allocator, item);
        }

        /// The items above `base` in an allocation of their own.
        fn take(allocator: Allocator, base: usize) Allocator.Error![]T {
            const items = stack.items[base..];
            if (items.len == 0) return &.{};
            const bytes = allocator.rawAlloc(items.len * @sizeOf(T), .of(T), @returnAddress()) orelse return error.OutOfMemory;
            const copy = @as([*]T, @ptrCast(@alignCast(bytes)))[0..items.len];
            @memcpy(copy, items);
            return copy;
        }
    };
}

/// What a parsed value contains, noted while parsing so that readers that
/// walk values (the copier) can skip walks that find nothing. `known` is
/// false for values not summarized: those are walked.
pub const Summary = packed struct(u8) {
    known: bool = false,
    references: bool = true,
    strings: bool = true,
    /// A dictionary whose /Type is /Page, /Pages or /Catalog.
    structure: bool = true,
    _: u4 = 0,

    pub const unknown: Summary = .{};

    /// Nothing in the value refers elsewhere, is a string, or is a
    /// page-tree or catalog dictionary: a stream's dictionary holds only
    /// what copier.plainValue accepts, any other value is such a value.
    pub fn plain(self: Summary) bool {
        return self.known and !self.references and !self.strings and !self.structure;
    }
};

/// Where a reference was written in parsed text: `data[start..end]`.
pub const ReferenceSpan = struct { start: usize, end: usize, reference: Ref };

pub const Parser = struct {
    allocator: Allocator,
    data: []const u8,
    position: usize = 0,
    string_formats: ?*StringFormats = null,
    /// When set, names without `#` escapes are returned as slices of `data`
    /// instead of copies; only for data that outlives the parsed objects.
    borrow: bool = false,
    /// When set, receives where each reference (`N G R`) was read, in order.
    references: ?*std.ArrayList(ReferenceSpan) = null,
    /// Set when a dictionary repeated a key (the last value is kept).
    repeated_key: bool = false,
    /// What the values parsed so far contain (see summary).
    saw_reference: bool = false,
    saw_string: bool = false,
    saw_structure: bool = false,
    saw_deep: bool = false,

    /// Walkers stop at 128 levels as the parser does, some a level earlier:
    /// values nested nearly that deep are left unsummarized, so that they
    /// still meet those limits. Noted per container (scalars nest in one).
    inline fn noteDepth(self: *Parser, depth: usize) void {
        if (depth >= 96) self.saw_deep = true;
    }

    /// The Summary of what was parsed since the parser was made.
    pub fn summary(self: *const Parser) Summary {
        if (self.saw_deep) return .unknown;
        return .{ .known = true, .references = self.saw_reference, .strings = self.saw_string, .structure = self.saw_structure };
    }

    fn noteReference(self: *Parser, start: usize, reference: Ref) !Object {
        self.saw_reference = true;
        if (self.references) |list| try list.append(self.allocator, .{ .start = start, .end = self.position, .reference = reference });
        return .{ .reference = reference };
    }

    fn stringValue(self: *Parser, literal: bool) !Object {
        self.saw_string = true;
        const start = self.position + 1;
        var bytes = if (literal) try self.literalString() else try self.hexString();
        if (self.string_formats) |formats| {
            if (bytes.len == 0) bytes = (try self.allocator.alloc(u8, 1))[0..0];
            try formats.own.put(self.allocator, @intFromPtr(bytes.ptr), .{ .literal = literal, .raw = self.data[start .. self.position - 1] });
        }
        return .{ .string = bytes };
    }

    /// Whitespace and comments. The whitespace loop is inlined into the
    /// callers (one or two spaces between most tokens); comments, rare, are
    /// left to skipComments.
    pub inline fn skip(self: *Parser) void {
        while (self.position < self.data.len and whitespace(self.data[self.position])) self.position += 1;
        if (self.position < self.data.len and self.data[self.position] == '%') self.skipComments();
    }

    fn skipComments(self: *Parser) void {
        while (self.position < self.data.len) {
            const byte = self.data[self.position];
            if (whitespace(byte)) {
                self.position += 1;
            } else if (byte == '%') {
                while (self.position < self.data.len and self.data[self.position] != 10 and self.data[self.position] != 13) self.position += 1;
            } else break;
        }
    }

    pub fn keyword(self: *Parser, comptime word: []const u8) bool {
        self.skip();
        if (self.data.len - self.position < word.len) return false;
        const text = self.data[self.position..][0..word.len];
        inline for (word, 0..) |byte, index| if (text[index] != byte) return false;
        const end = self.position + word.len;
        if (end < self.data.len and !delimiter(self.data[end])) return false;
        self.position = end;
        return true;
    }

    pub fn token(self: *Parser) ![]const u8 {
        self.skip();
        const start = self.position;
        while (self.position < self.data.len and !delimiter(self.data[self.position])) self.position += 1;
        if (start == self.position) return error.ExpectedToken;
        return self.data[start..self.position];
    }

    pub fn readUnsigned(self: *Parser, comptime Integer: type) !Integer {
        const text = try self.token();
        // Common case: a few plain digits.
        if (text.len <= 9) {
            var result: u32 = 0;
            for (text) |byte| {
                if (byte < '0' or byte > '9') return std.fmt.parseInt(Integer, text, 10) catch error.InvalidInteger;
                result = result * 10 + (byte - '0');
            }
            return std.math.cast(Integer, result) orelse error.InvalidInteger;
        }
        return std.fmt.parseInt(Integer, text, 10) catch error.InvalidInteger;
    }

    pub fn value(self: *Parser, depth: usize) anyerror!Object {
        if (depth >= 128) return error.ObjectNestingTooDeep;
        self.skip();
        if (self.position == self.data.len) return error.UnexpectedEndOfPdf;
        switch (self.data[self.position]) {
            '/' => return .{ .name = try self.name() },
            '(' => return self.stringValue(true),
            '<' => {
                if (startsWithAt(self.data, self.position, "<<")) return self.dictionary(depth);
                return self.stringValue(false);
            },
            '[' => {
                self.position += 1;
                self.noteDepth(depth);
                const stack = &Scratch(Object).stack;
                const base = stack.items.len;
                defer Scratch(Object).release(base);
                while (true) {
                    self.skip();
                    if (self.position == self.data.len) return error.UnterminatedArray;
                    if (self.data[self.position] == ']') {
                        self.position += 1;
                        return .{ .array = try Scratch(Object).take(self.allocator, base) };
                    }
                    const element = if (depth + 1 >= 128) try self.value(depth + 1) else try self.containerItem(depth + 1);
                    try Scratch(Object).push(element);
                }
            },
            else => {},
        }
        switch (self.data[self.position]) {
            'n' => if (self.keyword("null")) return .null,
            't' => if (self.keyword("true")) return .{ .boolean = true },
            'f' => if (self.keyword("false")) return .{ .boolean = false },
            else => {},
        }
        const number_start = self.position;
        if (try self.plainInteger()) |plain| return plain;
        const numeric = try self.token();
        if (fastNumber(numeric)) |number| switch (number) {
            .real => |real| return .{ .real = real },
            .integer => |integer| {
                const after_number = self.position;
                if (integer >= 0 and integer <= std.math.maxInt(u32)) {
                    if (self.referenceTail()) |generation| return self.noteReference(number_start, .{ .id = @intCast(integer), .generation = generation });
                }
                self.position = after_number;
                return .{ .integer = integer };
            },
        };
        var digits: usize = 0;
        var dots: usize = 0;
        for (numeric, 0..) |byte, index| {
            if (byte >= '0' and byte <= '9') digits += 1 else if (byte == '.') dots += 1 else if (index != 0 or (byte != '+' and byte != '-')) return error.InvalidNumber;
        }
        if (digits == 0 or dots > 1) return error.InvalidNumber;
        if (dots == 1) {
            const real = std.fmt.parseFloat(f64, numeric) catch return error.InvalidNumber;
            if (!std.math.isFinite(real)) return error.InvalidNumber;
            return .{ .real = real };
        }
        const integer = std.fmt.parseInt(i64, numeric, 10) catch {
            const real = std.fmt.parseFloat(f64, numeric) catch return error.InvalidNumber;
            if (!std.math.isFinite(real)) return error.InvalidNumber;
            return .{ .real = real };
        };
        const after_number = self.position;
        if (integer >= 0 and integer <= std.math.maxInt(u32)) {
            if (self.referenceTail()) |generation| return self.noteReference(number_start, .{ .id = @intCast(integer), .generation = generation });
        }
        self.position = after_number;
        return .{ .integer = integer };
    }

    /// Most numbers are plain unsigned integers (object numbers, widths,
    /// coordinates): read in one pass, with a following `G R` making a
    /// reference. Null, the position unchanged, for anything else (a sign,
    /// a point, a long run of digits): value's general path reads those.
    inline fn plainInteger(self: *Parser) !?Object {
        const data = self.data;
        const number_start = self.position;
        var at = number_start;
        var integer: u64 = 0;
        while (at < data.len and data[at] >= '0' and data[at] <= '9') : (at += 1) {
            if (at - number_start == 18) return null;
            integer = integer * 10 + (data[at] - '0');
        }
        if (at == number_start or (at < data.len and !delimiter(data[at]))) return null;
        self.position = at;
        if (integer <= std.math.maxInt(u32)) {
            if (self.referenceTail()) |generation| return try self.noteReference(number_start, .{ .id = @intCast(integer), .generation = generation });
            self.position = at;
        }
        return .{ .integer = @intCast(integer) };
    }

    /// `value` for an item of a container: names and plain integers (most
    /// items) without the call.
    inline fn containerItem(self: *Parser, depth: usize) !Object {
        // `skip` was called: the position is at the item.
        switch (self.data[self.position]) {
            '/' => return .{ .name = try self.name() },
            '0'...'9' => if (try self.plainInteger()) |plain| return plain,
            else => {},
        }
        return self.value(depth);
    }

    /// After an object number: the generation of a following `G R`, with
    /// the position after the `R`; null (position unspecified) otherwise.
    /// Plain digits and whitespace are read directly; anything else (a
    /// comment, a sign) takes readUnsigned and keyword, the general readers.
    fn referenceTail(self: *Parser) ?u16 {
        const data = self.data;
        var at = self.position;
        while (at < data.len and whitespace(data[at])) at += 1;
        if (at < data.len and data[at] >= '0' and data[at] <= '9') {
            const digits_start = at;
            var generation: u32 = 0;
            while (at < data.len and data[at] >= '0' and data[at] <= '9' and at - digits_start < 6) : (at += 1) generation = generation * 10 + (data[at] - '0');
            if (at < data.len and !delimiter(data[at])) {
                // More digits than fit (or a longer token): the general path.
                if (data[at] >= '0' and data[at] <= '9') return self.referenceTailSlow();
                return null;
            }
            if (generation > std.math.maxInt(u16)) return null;
            while (at < data.len and whitespace(data[at])) at += 1;
            if (at < data.len and data[at] == '%') return self.referenceTailSlow();
            if (at < data.len and data[at] == 'R' and (at + 1 == data.len or delimiter(data[at + 1]))) {
                self.position = at + 1;
                return @intCast(generation);
            }
            return null;
        }
        if (at < data.len and (data[at] == '%' or data[at] == '+')) return self.referenceTailSlow();
        return null;
    }

    fn referenceTailSlow(self: *Parser) ?u16 {
        const generation = self.readUnsigned(u16) catch return null;
        return if (self.keyword("R")) generation else null;
    }

    /// Advances past one value without allocating. For a top-level
    /// dictionary, `length` receives the text of its /Length value.
    pub fn skipValue(self: *Parser, depth: usize, length: ?*?[]const u8) anyerror!void {
        if (depth >= 128) return error.ObjectNestingTooDeep;
        self.skip();
        if (self.position == self.data.len) return error.UnexpectedEndOfPdf;
        const data = self.data;
        switch (data[self.position]) {
            '/' => {
                self.position += 1;
                while (self.position < data.len and !delimiter(data[self.position])) self.position += 1;
            },
            '(' => {
                self.position += 1;
                var nesting: usize = 1;
                while (self.position < data.len) {
                    self.position = nextStringSpecial(data, self.position);
                    if (self.position >= data.len) break;
                    const byte = data[self.position];
                    self.position += 1;
                    switch (byte) {
                        '\\' => self.position += 1,
                        '(' => nesting += 1,
                        ')' => {
                            nesting -= 1;
                            if (nesting == 0) return;
                        },
                        else => {},
                    }
                }
                return error.UnterminatedString;
            },
            '<' => {
                if (self.position + 1 < data.len and data[self.position + 1] == '<') {
                    // Nested values only need their end.
                    if (length == null) return self.skipComposite();
                    self.position += 2;
                    while (true) {
                        self.skip();
                        if (self.position + 1 >= data.len) return error.UnterminatedDictionary;
                        if (data[self.position] == '>' and data[self.position + 1] == '>') {
                            self.position += 2;
                            return;
                        }
                        if (data[self.position] != '/') return error.ExpectedDictionaryKey;
                        const key_start = self.position + 1;
                        try self.skipValue(depth + 1, null);
                        const key = data[key_start..self.position];
                        self.skip();
                        const value_start = self.position;
                        try self.skipValue(depth + 1, null);
                        if (length) |out| if (isName(key, "Length")) {
                            out.* = data[value_start..self.position];
                        };
                    }
                }
                const end = std.mem.indexOfScalarPos(u8, data, self.position, '>') orelse return error.UnterminatedString;
                self.position = end + 1;
            },
            '[' => {
                if (length == null) return self.skipComposite();
                self.position += 1;
                while (true) {
                    self.skip();
                    if (self.position == data.len) return error.UnterminatedArray;
                    if (data[self.position] == ']') {
                        self.position += 1;
                        return;
                    }
                    try self.skipValue(depth + 1, null);
                }
            },
            else => {
                const start = self.position;
                while (self.position < data.len and !delimiter(data[self.position])) self.position += 1;
                if (self.position == start) {
                    _ = try self.token();
                    return;
                }
                // `N G R` references are one value.
                if (!std.ascii.isDigit(data[start])) return;
                const after = self.position;
                // Fast check without comments; anything unusual takes the
                // general lookahead below.
                var at = after;
                while (at < data.len and whitespace(data[at])) at += 1;
                if (at == data.len) return;
                if (data[at] != '%') {
                    if (!std.ascii.isDigit(data[at])) return;
                    while (at < data.len and !delimiter(data[at])) at += 1;
                    while (at < data.len and whitespace(data[at])) at += 1;
                    if (at == data.len) return;
                    if (data[at] != '%') {
                        if (data[at] != 'R' or (at + 1 < data.len and !delimiter(data[at + 1]))) return;
                        self.position = at + 1;
                        return;
                    }
                }
                const second = self.token() catch "";
                if (second.len > 0 and std.ascii.isDigit(second[0]) and self.keyword("R")) return;
                self.position = after;
            },
        }
    }

    /// Skips the array or dictionary at `position` by matching brackets,
    /// stepping over strings and comments, without reading its entries.
    fn skipComposite(self: *Parser) !void {
        const data = self.data;
        var at = self.position;
        var depth: usize = 0;
        while (at < data.len) {
            const byte = data[at];
            if (!composite_specials[byte]) {
                at += 1;
                continue;
            }
            switch (byte) {
                '[' => {
                    depth += 1;
                    at += 1;
                },
                ']' => {
                    at += 1;
                    depth -|= 1;
                    if (depth == 0) break;
                },
                '<' => if (at + 1 < data.len and data[at + 1] == '<') {
                    depth += 1;
                    at += 2;
                } else {
                    at = (std.mem.indexOfScalarPos(u8, data, at, '>') orelse return error.UnterminatedString) + 1;
                },
                '>' => if (at + 1 < data.len and data[at + 1] == '>') {
                    at += 2;
                    depth -|= 1;
                    if (depth == 0) break;
                } else {
                    at += 1;
                },
                '(' => {
                    at += 1;
                    var nesting: usize = 1;
                    while (true) {
                        at = nextStringSpecial(data, at);
                        if (at >= data.len) return error.UnterminatedString;
                        const special = data[at];
                        at += 1;
                        switch (special) {
                            '\\' => at += 1,
                            '(' => nesting += 1,
                            ')' => {
                                nesting -= 1;
                                if (nesting == 0) break;
                            },
                            else => {},
                        }
                    }
                },
                '%' => while (at < data.len and data[at] != 10 and data[at] != 13) {
                    at += 1;
                },
                else => unreachable,
            }
        } else return error.UnterminatedDictionary;
        self.position = at;
    }

    fn name(self: *Parser) ![]const u8 {
        self.position += 1;
        if (self.borrow) {
            const start = self.position;
            var end = start;
            while (end < self.data.len and !name_stops[self.data[end]]) end += 1;
            if (end == self.data.len or self.data[end] != '#') {
                self.position = end;
                return self.data[start..end];
            }
        }
        var result: std.ArrayList(u8) = .empty;
        errdefer result.deinit(self.allocator);
        while (self.position < self.data.len and !delimiter(self.data[self.position])) {
            const byte = self.data[self.position];
            self.position += 1;
            if (byte == '#') {
                if (self.data.len - self.position < 2) return error.InvalidNameEscape;
                const decoded = std.fmt.parseInt(u8, self.data[self.position..][0..2], 16) catch return error.InvalidNameEscape;
                try result.append(self.allocator, decoded);
                self.position += 2;
            } else try result.append(self.allocator, byte);
        }
        return result.toOwnedSlice(self.allocator);
    }

    fn dictionary(self: *Parser, depth: usize) anyerror!Object {
        self.position += 2;
        self.noteDepth(depth);
        const stack = &Scratch(Entry).stack;
        const base = stack.items.len;
        defer Scratch(Entry).release(base);
        // One bit per (length, first byte) of the keys read: a key whose bit
        // is clear repeats none of them, so the scan for it is skipped.
        var seen: u64 = 0;
        // Past `indexed_from` entries the 64 bits are all set, so keys are
        // found by a hash index instead of a scan (a dictionary with
        // thousands of keys would parse in quadratic time).
        const indexed_from = 32;
        var index: std.StringHashMapUnmanaged(u32) = .empty;
        defer index.deinit(scratch_allocator);
        while (true) {
            self.skip();
            if (startsWithAt(self.data, self.position, ">>")) {
                self.position += 2;
                return .{ .dictionary = try Scratch(Entry).take(self.allocator, base) };
            }
            if (self.position == self.data.len or self.data[self.position] != '/') return error.ExpectedDictionaryKey;
            const key = try self.name();
            self.skip();
            if (self.position == self.data.len) return error.UnexpectedEndOfPdf;
            const item = if (depth + 1 >= 128) try self.value(depth + 1) else try self.containerItem(depth + 1);
            if (key.len == 4 and std.mem.readInt(u32, key[0..4], .little) == type_key and item == .name) {
                const kind = item.name;
                if (keyEql(kind, "Page") or keyEql(kind, "Pages") or keyEql(kind, "Catalog")) self.saw_structure = true;
            }
            const count = stack.items.len - base;
            if (count >= indexed_from) {
                if (index.count() == 0) {
                    try index.ensureTotalCapacity(scratch_allocator, indexed_from * 2);
                    for (stack.items[base..], 0..) |entry, position| index.putAssumeCapacity(entry.key, @intCast(position));
                }
                const slot = try index.getOrPut(scratch_allocator, key);
                if (slot.found_existing) {
                    stack.items[base + slot.value_ptr.*].value = item;
                    self.repeated_key = true;
                } else {
                    slot.value_ptr.* = @intCast(count);
                    try Scratch(Entry).push(.{ .key = key, .value = item });
                }
                continue;
            }
            const bit = @as(u64, 1) << @truncate(key.len *% 7 +% (if (key.len != 0) key[0] else 0));
            var replaced = false;
            if (seen & bit != 0) for (stack.items[base..]) |*entry| {
                if (keyEql(entry.key, key)) {
                    entry.value = item;
                    replaced = true;
                    self.repeated_key = true;
                    break;
                }
            };
            seen |= bit;
            if (!replaced) try Scratch(Entry).push(.{ .key = key, .value = item });
        }
    }

    fn hexString(self: *Parser) ![]const u8 {
        self.position += 1;
        // Common case: pairs of hex digits up to `>`, decoded into a buffer
        // of the exact size.
        if (std.mem.indexOfScalarPos(u8, self.data, self.position, '>')) |end| {
            const digits = self.data[self.position..end];
            if (digits.len % 2 == 0) plain: {
                const bytes = try self.allocator.alloc(u8, digits.len / 2);
                for (bytes, 0..) |*byte, index| {
                    const high = hex_values[digits[index * 2]];
                    const low = hex_values[digits[index * 2 + 1]];
                    if (high | low > 15) {
                        self.allocator.free(bytes);
                        break :plain;
                    }
                    byte.* = high << 4 | low;
                }
                self.position = end + 1;
                return bytes;
            }
        }
        var result: std.ArrayList(u8) = .empty;
        errdefer result.deinit(self.allocator);
        var high: ?u8 = null;
        while (self.position < self.data.len) {
            const byte = self.data[self.position];
            self.position += 1;
            if (byte == '>') {
                if (high) |nibble| try result.append(self.allocator, nibble << 4);
                return result.toOwnedSlice(self.allocator);
            }
            if (whitespace(byte)) continue;
            // Other characters are skipped, as pdf.js and pdf-lib read them.
            const nibble = std.fmt.charToDigit(byte, 16) catch continue;
            if (high) |previous| {
                try result.append(self.allocator, previous << 4 | nibble);
                high = null;
            } else high = nibble;
        }
        return error.UnterminatedString;
    }

    fn literalString(self: *Parser) ![]const u8 {
        self.position += 1;
        // Common case: no escape, nested parenthesis or carriage return
        // before the closing parenthesis, so the bytes are copied as they are.
        plain: {
            const start = self.position;
            var at = start;
            while (at < self.data.len) : (at += 1) switch (self.data[at]) {
                ')' => {
                    const bytes = try self.allocator.dupe(u8, self.data[start..at]);
                    self.position = at + 1;
                    return bytes;
                },
                '(', '\\', 13 => break :plain,
                else => {},
            };
        }
        var result: std.ArrayList(u8) = .empty;
        errdefer result.deinit(self.allocator);
        var nesting: usize = 1;
        while (self.position < self.data.len) {
            var byte = self.data[self.position];
            self.position += 1;
            switch (byte) {
                '(' => nesting += 1,
                ')' => {
                    nesting -= 1;
                    if (nesting == 0) return result.toOwnedSlice(self.allocator);
                },
                '\\' => {
                    if (self.position == self.data.len) return error.UnterminatedString;
                    byte = self.data[self.position];
                    self.position += 1;
                    switch (byte) {
                        'n' => byte = 10,
                        'r' => byte = 13,
                        't' => byte = 9,
                        'b' => byte = 8,
                        'f' => byte = 12,
                        10 => continue,
                        13 => {
                            if (self.position < self.data.len and self.data[self.position] == 10) self.position += 1;
                            continue;
                        },
                        '0'...'7' => {
                            var octal: u16 = byte - '0';
                            var count: usize = 1;
                            while (count < 3 and self.position < self.data.len) : (count += 1) {
                                const next = self.data[self.position];
                                if (next < '0' or next > '7') break;
                                octal = octal * 8 + next - '0';
                                self.position += 1;
                            }
                            byte = @truncate(octal);
                        },
                        else => {},
                    }
                },
                13 => {
                    if (self.position < self.data.len and self.data[self.position] == 10) self.position += 1;
                    byte = 10;
                },
                else => {},
            }
            try result.append(self.allocator, byte);
        }
        return error.UnterminatedString;
    }
};

test "PDF tokens preserve escapes, references and numeric lookahead" {
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    var parser = Parser{ .allocator = arena.allocator(), .data = "[12 3.5 -.5 +4 /A#20B (one\\050(two)\\051\\\r\nend\r\n) <A b C> 12 3 R true null]" };
    const object = try parser.value(0);
    const values = object.array;
    try std.testing.expectEqual(@as(i64, 12), values[0].integer);
    try std.testing.expectEqual(@as(f64, -0.5), values[2].real);
    try std.testing.expectEqualStrings("A B", values[4].name);
    try std.testing.expectEqualStrings("one((two))end\n", values[5].string);
    try std.testing.expectEqualSlices(u8, &.{ 0xab, 0xc0 }, values[6].string);
    try std.testing.expectEqualDeep(Ref{ .id = 12, .generation = 3 }, values[7].reference);
    try std.testing.expect(values[8].boolean);
    try std.testing.expect(values[9] == .null);
}

test "reference lookahead matches the general readers" {
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    const Case = struct { text: []const u8, items: usize, reference: ?Ref };
    const cases = [_]Case{
        .{ .text = "[5 0 R]", .items = 1, .reference = .{ .id = 5, .generation = 0 } },
        .{ .text = "[5 0R]", .items = 0, .reference = null },
        .{ .text = "[5\n0\rR/X]", .items = 2, .reference = .{ .id = 5, .generation = 0 } },
        .{ .text = "[5 %c\n 0 %d\n R]", .items = 1, .reference = .{ .id = 5, .generation = 0 } },
        .{ .text = "[5 +2 R]", .items = 1, .reference = .{ .id = 5, .generation = 2 } },
        .{ .text = "[5 65535 R]", .items = 1, .reference = .{ .id = 5, .generation = 65535 } },
        .{ .text = "[5 65536 R]", .items = 0, .reference = null },
        .{ .text = "[5 0000007 R]", .items = 1, .reference = .{ .id = 5, .generation = 7 } },
        .{ .text = "[5 0.5 R]", .items = 0, .reference = null },
        .{ .text = "[5 0 Rx]", .items = 0, .reference = null },
        .{ .text = "[1 2 3]", .items = 3, .reference = null },
        .{ .text = "[5 0 /R]", .items = 3, .reference = null },
        .{ .text = "[5 1234567 R]", .items = 0, .reference = null },
        .{ .text = "[5 0 R", .items = 0, .reference = null },
    };
    for (cases) |case| {
        const text = try std.mem.replaceOwned(u8, arena.allocator(), case.text, "\\n", "\n");
        const unescaped = try std.mem.replaceOwned(u8, arena.allocator(), text, "\\r", "\r");
        var parser = Parser{ .allocator = arena.allocator(), .data = unescaped };
        const object = parser.value(0) catch {
            try std.testing.expectEqual(@as(usize, 0), case.items);
            continue;
        };
        try std.testing.expectEqual(case.items, object.array.len);
        if (case.reference) |reference| try std.testing.expectEqualDeep(reference, object.array[0].reference) else try std.testing.expect(object.array[0] != .reference);
    }
}

test "invalid and excessively nested tokens fail with bounded recursion" {
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    const invalid = [_][]const u8{ "[", "<< /Key >>", "<0f", "(unterminated", "1e9", "/a#xy", "trueSuffix", ".", "1.2.3" };
    for (invalid) |data| {
        var parser = Parser{ .allocator = arena.allocator(), .data = data };
        if (parser.value(0)) |_| return error.ExpectedInvalidPdf else |_| {}
    }
    var nested: [259]u8 = undefined;
    @memset(nested[0..129], '[');
    nested[129] = '0';
    @memset(nested[130..], ']');
    var parser = Parser{ .allocator = arena.allocator(), .data = &nested };
    try std.testing.expectError(error.ObjectNestingTooDeep, parser.value(0));
}

test "boolean null and maximum native references retain canonical serialized bytes" {
    const values = [_]Object{ .{ .boolean = true }, .{ .boolean = false }, .null, .{ .reference = .{ .id = 0 } }, .{ .reference = .{ .id = 4294967295, .generation = 65535 } } };
    const expected = [_][]const u8{ "true", "false", "null", "0 0 R", "4294967295 65535 R" };
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    for (values, expected) |value, text| {
        var output: std.Io.Writer.Allocating = .init(arena.allocator());
        try value.write(&output.writer);
        try std.testing.expectEqualStrings(text, output.written());
        var parser = Parser{ .allocator = arena.allocator(), .data = output.written() };
        try std.testing.expectEqualDeep(value, try parser.value(0));
    }
}

test "integer syntax outside i64 retains finite PDF number values" {
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    const texts = [_][]const u8{ "1000000000000000000000", "-1000000000000000000000", "18446744073709551616" };
    const expected = [_]f64{ 1e21, -1e21, 18446744073709551616.0 };
    for (texts, expected) |text, value| {
        var parser = Parser{ .allocator = arena.allocator(), .data = text };
        try std.testing.expectEqual(value, (try parser.value(0)).real);
    }
    var overflow: [401]u8 = @splat('0');
    overflow[0] = '1';
    var parser = Parser{ .allocator = arena.allocator(), .data = &overflow };
    try std.testing.expectError(error.InvalidNumber, parser.value(0));
}

fn exerciseStringFormats(allocator: Allocator) !void {
    exerciseStringFormatDocument(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
}

fn exerciseStringFormatDocument(allocator: Allocator) !void {
    var arena = @import("arena.zig").Arena.init(allocator);
    defer arena.deinit();
    var formats: StringFormats = .{};
    var parser = Parser{ .allocator = arena.allocator(), .data = "[(one\\n\\050two\\051\\\r\nend) <aB C> () <>]", .string_formats = &formats };
    const value = try parser.value(0);
    try std.testing.expectEqualStrings("one\n(two)end", value.array[0].string);
    try std.testing.expectEqualSlices(u8, &.{ 0xab, 0xc0 }, value.array[1].string);
    try std.testing.expect(formats.get(@intFromPtr(value.array[0].string.ptr)).?.literal);
    try std.testing.expect(!formats.get(@intFromPtr(value.array[1].string.ptr)).?.literal);
    try std.testing.expect(@intFromPtr(value.array[2].string.ptr) != @intFromPtr(value.array[3].string.ptr));
    var output: std.Io.Writer.Allocating = .init(allocator);
    defer output.deinit();
    try value.writeWithStringFormats(&output.writer, &formats);
    try std.testing.expectEqualStrings("[(one\\n\\050two\\051\\\r\nend) <aB C> () <> ]", output.written());
}

test "literal and hex string lexemes retain types and release failed allocations" {
    var backing = std.testing.FailingAllocator.init(std.testing.allocator, .{ .resize_fail_index = 0 });
    try std.testing.checkAllAllocationFailures(backing.allocator(), exerciseStringFormats, .{});
}

/// The next `\\`, `(` or `)` at or after `start` (data.len if none), 16 bytes
/// at a time: literal strings are mostly plain text.
/// `std.mem.eql` for dictionary keys, compared inline: keys are short and
/// mostly differ in length or first byte, and small builds (WebAssembly)
/// call std.mem.eql and its eqlBytes rather than inline them.
pub inline fn keyEql(a: []const u8, b: []const u8) bool {
    if (a.len != b.len) return false;
    for (a, b) |x, y| if (x != y) return false;
    return true;
}

/// Whether `name` is `literal`, compared inline (see keyEql).
pub inline fn isName(name: []const u8, comptime literal: []const u8) bool {
    if (name.len != literal.len) return false;
    inline for (literal, 0..) |byte, index| if (name[index] != byte) return false;
    return true;
}

/// Whether `data[at..]` starts with `literal`, compared inline (see keyEql).
pub inline fn startsWithAt(data: []const u8, at: usize, comptime literal: []const u8) bool {
    if (data.len - at < literal.len) return false;
    inline for (literal, 0..) |byte, index| if (data[at + index] != byte) return false;
    return true;
}

const dictionary_stops = blk: {
    var table: [256]bool = @splat(false);
    for ("<>[]/(%") |byte| table[byte] = true;
    break :blk table;
};

pub const ScannedDictionary = struct { end: usize, length: ?[]const u8 };

/// The end of the dictionary at `start` (its text begins with `<<`) and the
/// text of its top-level /Length value, in one pass that stops only at
/// `<>[]/(%`. Null for anything it does not handle (a literal string, a
/// comment, a repeated top-level /Length, a /Length value other than an
/// integer or reference, unbalanced or very deep brackets): callers then
/// use `Parser.skipValue`.
pub fn scanStreamDictionary(data: []const u8, start: usize) ?ScannedDictionary {
    if (data.len - start < 2 or data[start] != '<' or data[start + 1] != '<') return null;
    var at = start + 2;
    // One bit per open bracket, set for arrays; the outer dictionary is bit 0.
    var arrays: u64 = 0;
    var depth: u6 = 1;
    var length: ?[]const u8 = null;
    while (true) {
        while (at < data.len and !dictionary_stops[data[at]]) at += 1;
        if (at >= data.len) return null;
        switch (data[at]) {
            '<' => {
                if (at + 1 < data.len and data[at + 1] == '<') {
                    if (depth == 63) return null;
                    arrays &= ~(@as(u64, 1) << depth);
                    depth += 1;
                    at += 2;
                } else {
                    const end = std.mem.indexOfScalarPos(u8, data, at, '>') orelse return null;
                    at = end + 1;
                }
            },
            '>' => {
                if (at + 1 >= data.len or data[at + 1] != '>') return null;
                if (arrays & (@as(u64, 1) << (depth - 1)) != 0) return null;
                depth -= 1;
                at += 2;
                if (depth == 0) return .{ .end = at, .length = length };
            },
            '[' => {
                if (depth == 63) return null;
                arrays |= @as(u64, 1) << depth;
                depth += 1;
                at += 1;
            },
            ']' => {
                if (depth == 1 or arrays & (@as(u64, 1) << (depth - 1)) == 0) return null;
                depth -= 1;
                at += 1;
            },
            '/' => {
                const name_start = at + 1;
                at += 1;
                while (at < data.len and !delimiter(data[at])) at += 1;
                if (depth != 1 or !keyEql(data[name_start..at], "Length")) continue;
                if (length != null) return null;
                while (at < data.len and whitespace(data[at])) at += 1;
                const value_start = at;
                const first_end = digitsEnd(data, at) orelse return null;
                at = first_end;
                // `N G R`
                var probe = first_end;
                while (probe < data.len and whitespace(data[probe])) probe += 1;
                if (probe > first_end) if (digitsEnd(data, probe)) |second_end| {
                    var r = second_end;
                    while (r < data.len and whitespace(data[r])) r += 1;
                    if (r > second_end and r < data.len and data[r] == 'R' and (r + 1 == data.len or delimiter(data[r + 1]))) at = r + 1;
                };
                length = data[value_start..at];
            },
            else => return null,
        }
    }
}

/// The position after `id generation obj` at `offset`, when the text there
/// is exactly that in its plain form (digits separated by whitespace, no
/// comments): null otherwise, for the caller to read it the general way.
pub fn plainObjectHeaderEnd(data: []const u8, offset: usize, id: u32, generation: u16) ?usize {
    var at = offset;
    while (at < data.len and whitespace(data[at])) at += 1;
    const found_id = plainUnsigned(data, &at, 10) orelse return null;
    const found_generation = plainUnsigned(data, &at, 5) orelse return null;
    if (found_id != id or found_generation != generation) return null;
    if (!startsWithAt(data, at, "obj")) return null;
    at += 3;
    if (at < data.len and !delimiter(data[at])) return null;
    return at;
}

/// At most `limit` digits followed by whitespace, which is skipped (null
/// before a comment).
fn plainUnsigned(data: []const u8, at: *usize, comptime limit: usize) ?u64 {
    const start = at.*;
    var value: u64 = 0;
    var end = start;
    while (end < data.len and end - start < limit and data[end] >= '0' and data[end] <= '9') : (end += 1) value = value * 10 + (data[end] - '0');
    if (end == start or end == data.len or !whitespace(data[end])) return null;
    while (end < data.len and whitespace(data[end])) end += 1;
    if (end < data.len and data[end] == '%') return null;
    at.* = end;
    return value;
}

test "the parser summarizes what a value holds" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const Case = struct { text: []const u8, references: bool, strings: bool, structure: bool };
    const cases = [_]Case{
        .{ .text = "<< /Type /Font /Widths [ 1 2 3 ] /Name /F1 >>", .references = false, .strings = false, .structure = false },
        .{ .text = "<< /Font << /F1 12 0 R >> >>", .references = true, .strings = false, .structure = false },
        .{ .text = "[ 1 (text) ]", .references = false, .strings = true, .structure = false },
        .{ .text = "[ << /Type /Page >> ]", .references = false, .strings = false, .structure = true },
        .{ .text = "<< /Ty#70e /Pages /Count 0 >>", .references = false, .strings = false, .structure = true },
        .{ .text = "<< /Type /Catalog /Type /Font >>", .references = false, .strings = false, .structure = true },
        .{ .text = "<< /Kids [ 1 0 R 2 0 R ] /A <00> >>", .references = true, .strings = true, .structure = false },
        .{ .text = "12 0 R", .references = true, .strings = false, .structure = false },
    };
    for (cases) |case| {
        var parser = Parser{ .allocator = arena.allocator(), .data = case.text, .borrow = true };
        _ = try parser.value(0);
        const summary = parser.summary();
        try std.testing.expect(summary.known);
        try std.testing.expectEqual(case.references, summary.references);
        try std.testing.expectEqual(case.strings, summary.strings);
        try std.testing.expectEqual(case.structure, summary.structure);
    }
    // Values nested nearly as deep as the parser reads are not summarized.
    const deep = comptime blk: {
        var text: [200]u8 = undefined;
        for (0..100) |index| {
            text[index] = '[';
            text[100 + index] = ']';
        }
        break :blk text;
    };
    var parser = Parser{ .allocator = arena.allocator(), .data = &deep };
    _ = try parser.value(0);
    try std.testing.expect(!parser.summary().known);
}

test "repeated dictionary keys keep the last value in the first place" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    // Keys that share a length and first byte, and keys that repeat.
    var parser = Parser{ .allocator = arena.allocator(), .data = "<< /Ab 1 /Ac 2 /Ab 3 /B 4 /Ac 5 /B 6 >>" };
    const value = try parser.value(0);
    try std.testing.expect(parser.repeated_key);
    const entries = value.dictionary;
    try std.testing.expectEqual(@as(usize, 3), entries.len);
    try std.testing.expectEqualStrings("Ab", entries[0].key);
    try std.testing.expectEqual(@as(i64, 3), entries[0].value.integer);
    try std.testing.expectEqualStrings("Ac", entries[1].key);
    try std.testing.expectEqual(@as(i64, 5), entries[1].value.integer);
    try std.testing.expectEqualStrings("B", entries[2].key);
    try std.testing.expectEqual(@as(i64, 6), entries[2].value.integer);
}

test "plainObjectHeaderEnd reads plain headers and leaves the rest to the parser" {
    try std.testing.expectEqual(@as(?usize, 8), plainObjectHeaderEnd("12 0 obj<<>>", 0, 12, 0));
    try std.testing.expectEqual(@as(?usize, 14), plainObjectHeaderEnd("\n 0012\r\n3  obj\n", 0, 12, 3));
    try std.testing.expectEqual(@as(?usize, 13), plainObjectHeaderEnd("x 7 65535 obj", 2, 7, 65535));
    try std.testing.expectEqual(@as(?usize, null), plainObjectHeaderEnd("12 0 obj", 0, 13, 0));
    try std.testing.expectEqual(@as(?usize, null), plainObjectHeaderEnd("12 1 obj", 0, 12, 0));
    try std.testing.expectEqual(@as(?usize, null), plainObjectHeaderEnd("12 0 objx", 0, 12, 0));
    try std.testing.expectEqual(@as(?usize, null), plainObjectHeaderEnd("12 %c\n0 obj", 0, 12, 0));
    try std.testing.expectEqual(@as(?usize, null), plainObjectHeaderEnd("12/0 obj", 0, 12, 0));
    try std.testing.expectEqual(@as(?usize, null), plainObjectHeaderEnd("12 0 ob", 0, 12, 0));
    try std.testing.expectEqual(@as(?usize, null), plainObjectHeaderEnd("99999999999 0 obj", 0, 12, 0));
    try std.testing.expectEqual(@as(?usize, null), plainObjectHeaderEnd("12", 0, 12, 0));
}

/// The value of a /Length text `scanStreamDictionary` returned: `N` or
/// `N G R` in plain digits and whitespace. Null for any other text.
pub fn plainLengthValue(text: []const u8) ?Object {
    var at: usize = 0;
    var first: u64 = 0;
    while (at < text.len and text[at] >= '0' and text[at] <= '9') : (at += 1) {
        if (at == 18) return null;
        first = first * 10 + (text[at] - '0');
    }
    if (at == 0) return null;
    if (at == text.len) return .{ .integer = @intCast(first) };
    while (at < text.len and whitespace(text[at])) at += 1;
    const second_start = at;
    var second: u64 = 0;
    while (at < text.len and text[at] >= '0' and text[at] <= '9') : (at += 1) {
        if (at - second_start == 5) return null;
        second = second * 10 + (text[at] - '0');
    }
    if (at == second_start) return null;
    while (at < text.len and whitespace(text[at])) at += 1;
    if (at + 1 != text.len or text[at] != 'R') return null;
    const id = std.math.cast(u32, first) orelse return null;
    const generation = std.math.cast(u16, second) orelse return null;
    return .{ .reference = .{ .id = id, .generation = generation } };
}

test "plainLengthValue reads integers and references" {
    try std.testing.expectEqual(@as(i64, 52), plainLengthValue("52").?.integer);
    const reference = plainLengthValue("12 0 R").?.reference;
    try std.testing.expectEqual(@as(u32, 12), reference.id);
    try std.testing.expectEqual(@as(u16, 0), reference.generation);
    try std.testing.expectEqual(@as(u16, 7), plainLengthValue("3\n7\rR").?.reference.generation);
    try std.testing.expect(plainLengthValue("") == null);
    try std.testing.expect(plainLengthValue("12 0") == null);
    try std.testing.expect(plainLengthValue("12 0 R x") == null);
    try std.testing.expect(plainLengthValue("1.5") == null);
    try std.testing.expect(plainLengthValue("99999999999 0 R") == null);
    try std.testing.expect(plainLengthValue("1 99999 R") == null);
    try std.testing.expect(plainLengthValue("1234567890123456789") == null);
}

/// The end of the unsigned integer at `at` (digits followed by a
/// delimiter), or null.
fn digitsEnd(data: []const u8, at: usize) ?usize {
    var end = at;
    while (end < data.len and data[end] >= '0' and data[end] <= '9') end += 1;
    if (end == at or (end < data.len and !delimiter(data[end]))) return null;
    return end;
}

test "scanStreamDictionary finds the end and the top-level /Length" {
    const text = "<</Filter/FlateDecode/DecodeParms<</Length 9>>/BBox[0 0 10 10]/Length 12 0 R/R <ab>>>stream";
    const found = scanStreamDictionary(text, 0).?;
    try std.testing.expectEqualStrings("12 0 R", found.length.?);
    try std.testing.expectEqualStrings("stream", text[found.end..]);
    const direct = scanStreamDictionary("<< /Length 42 /N 3 >>", 0).?;
    try std.testing.expectEqualStrings("42", direct.length.?);
    try std.testing.expect(scanStreamDictionary("<</Length 4/Length 5>>", 0) == null);
    try std.testing.expect(scanStreamDictionary("<</T (x)/Length 4>>", 0) == null);
    try std.testing.expect(scanStreamDictionary("<</A [1 2>>", 0) == null);
    try std.testing.expect(scanStreamDictionary("<</Length /X>>", 0) == null);
    try std.testing.expect(scanStreamDictionary("<</A 1", 0) == null);
    const none = scanStreamDictionary("<</A[<</Length 3>>]>>", 0).?;
    try std.testing.expect(none.length == null);
}

fn nextStringSpecial(data: []const u8, start: usize) usize {
    const Vector = @Vector(16, u8);
    var at = start;
    while (at + 16 <= data.len) : (at += 16) {
        const chunk: Vector = data[at..][0..16].*;
        const hits = (chunk == @as(Vector, @splat('\\'))) | (chunk == @as(Vector, @splat('('))) | (chunk == @as(Vector, @splat(')')));
        if (@reduce(.Or, hits)) {
            const mask: u16 = @bitCast(hits);
            return at + @ctz(mask);
        }
    }
    while (at < data.len) : (at += 1) switch (data[at]) {
        '\\', '(', ')' => return at,
        else => {},
    };
    return data.len;
}

test "integers are written in full whatever room the writer has" {
    const values = [_]i64{ 0, 7, -7, 10, 99, 100, -100, 999, 1000, 12345, -987654, 1234567890123, std.math.maxInt(i64), std.math.minInt(i64) + 1 };
    for (values) |value| {
        var expected: [32]u8 = undefined;
        const text = try std.fmt.bufPrint(&expected, "{d}", .{value});
        var roomy: [64]u8 = undefined;
        var wide = std.Io.Writer.fixed(&roomy);
        try writeInteger(&wide, value);
        try std.testing.expectEqualStrings(text, wide.buffered());
        var tight_buffer: [32]u8 = undefined;
        var tight = std.Io.Writer.fixed(tight_buffer[0..text.len]);
        try writeInteger(&tight, value);
        try std.testing.expectEqualStrings(text, tight.buffered());
    }
}

test "nested containers parse through the shared scratch stacks" {
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    var parser = Parser{ .allocator = arena.allocator(), .data = "<< /A [1 [2 3] << /B 4 /A 5 >> []] /C << >> /A 6 /D [7] >>" };
    const parsed = try parser.value(0);
    try std.testing.expectEqual(@as(usize, 3), parsed.dictionary.len);
    try std.testing.expectEqual(@as(i64, 6), parsed.get("A").?.integer);
    try std.testing.expectEqual(@as(usize, 0), parsed.get("C").?.dictionary.len);
    try std.testing.expectEqual(@as(i64, 7), parsed.get("D").?.array[0].integer);
    try std.testing.expectEqual(@as(usize, 0), Scratch(Object).stack.items.len);
    try std.testing.expectEqual(@as(usize, 0), Scratch(Entry).stack.items.len);
    // Errors leave the stacks empty too.
    var broken = Parser{ .allocator = arena.allocator(), .data = "<< /A [1 2 << /B" };
    try std.testing.expect(std.meta.isError(broken.value(0)));
    try std.testing.expectEqual(@as(usize, 0), Scratch(Object).stack.items.len);
    try std.testing.expectEqual(@as(usize, 0), Scratch(Entry).stack.items.len);
    // A container larger than the kept size is released afterwards.
    var large: std.Io.Writer.Allocating = .init(std.testing.allocator);
    defer large.deinit();
    try large.writer.writeByte('[');
    for (0..20000) |index| try large.writer.print("{d} ", .{index});
    try large.writer.writeByte(']');
    var long = Parser{ .allocator = arena.allocator(), .data = large.written() };
    try std.testing.expectEqual(@as(usize, 20000), (try long.value(0)).array.len);
    try std.testing.expectEqual(@as(usize, 0), Scratch(Object).stack.capacity);
}
