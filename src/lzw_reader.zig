const std = @import("std");

pub const Arrays = struct { values: []u8, lengths: []align(1) u16, previous: []align(1) u16, sequence: []u8 };
pub const State = struct { next_code: u32 = 258, code_length: u4 = 9, previous_code: ?u16 = null, sequence_length: u32 = 0, early_change: u1 = 1 };
pub const Action = enum { Data, Clear, End };
pub const Result = struct { state: State, action: Action };

pub fn step(arrays: Arrays, initial: State, code: ?u16) !Result {
    if (arrays.values.len != 4096 or arrays.lengths.len != 4096 or arrays.previous.len != 4096 or arrays.sequence.len != 4096) return error.InvalidLzwReaderArrays;
    if (initial.next_code < 258 or initial.next_code >= std.math.maxInt(u32) - 1 or initial.code_length < 9 or initial.code_length > 12 or initial.sequence_length == std.math.maxInt(u32)) return error.InvalidLzwReaderState;
    if (code != null and code.? > 4095) return error.InvalidLzwReaderCode;
    var state = initial;
    if (code == 256) {
        state.next_code = 258;
        state.code_length = 9;
        state.sequence_length = 0;
        return .{ .state = state, .action = .Clear };
    }
    if (code == 257) return .{ .state = state, .action = .End };
    const has_previous = state.sequence_length > 0;
    if (code == null or code.? < 256) {
        arrays.sequence[0] = @intCast(code orelse 0);
        state.sequence_length = 1;
    } else if (code.? < state.next_code) {
        state.sequence_length = arrays.lengths[code.?];
        var remaining = state.sequence_length;
        var current: ?u16 = code;
        while (remaining > 0) {
            remaining -= 1;
            const valid = current != null and current.? < 4096;
            if (remaining < arrays.sequence.len) arrays.sequence[remaining] = if (valid) arrays.values[current.?] else 0;
            current = if (valid) arrays.previous[current.?] else null;
        }
    } else {
        if (state.sequence_length < arrays.sequence.len) arrays.sequence[state.sequence_length] = arrays.sequence[0];
        state.sequence_length += 1;
    }
    if (has_previous) {
        if (state.next_code < 4096) {
            arrays.previous[state.next_code] = state.previous_code orelse 0;
            arrays.lengths[state.next_code] = if (state.previous_code != null and state.previous_code.? < 4096) arrays.lengths[state.previous_code.?] +% 1 else 0;
            arrays.values[state.next_code] = arrays.sequence[0];
        }
        state.next_code += 1;
        const threshold = state.next_code + @as(u32, state.early_change);
        if (std.math.isPowerOfTwo(threshold)) state.code_length = @intCast(@min(12, std.math.log2_int(u32, threshold) + 1));
    }
    state.previous_code = code;
    return .{ .state = state, .action = .Data };
}

test "incremental LZW dictionary steps retain clear, fallback, null and bounded storage semantics" {
    var values: [4096]u8 = @splat(0);
    var lengths: [4096]u16 = @splat(0);
    var previous: [4096]u16 = @splat(0);
    var sequence: [4096]u8 = @splat(0);
    for (0..256) |index| {
        values[index] = @intCast(index);
        lengths[index] = 1;
    }
    const arrays = Arrays{ .values = &values, .lengths = &lengths, .previous = &previous, .sequence = &sequence };
    var state: State = .{};
    for ([_]u16{ 256, 65, 66, 258 }) |code| state = (try step(arrays, state, code)).state;
    try std.testing.expectEqualStrings("AB", sequence[0..state.sequence_length]);
    try std.testing.expectEqual(@as(u32, 260), state.next_code);
    try std.testing.expectEqual(Action.End, (try step(arrays, state, 257)).action);
    state = (try step(arrays, state, 256)).state;
    state = (try step(arrays, state, 65)).state;
    state = (try step(arrays, state, 258)).state;
    try std.testing.expectEqualStrings("AA", sequence[0..state.sequence_length]);
    state = (try step(arrays, state, null)).state;
    try std.testing.expectEqual(@as(u8, 0), sequence[0]);
    const null_slot = state.next_code;
    state = (try step(arrays, state, null)).state;
    try std.testing.expectEqual(@as(u16, 0), lengths[null_slot]);
    state.next_code = 4096;
    state = (try step(arrays, state, 65)).state;
    try std.testing.expectEqual(@as(u32, 4097), state.next_code);
    try std.testing.expectError(error.InvalidLzwReaderCode, step(arrays, state, 4096));
}
