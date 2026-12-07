//! zlib's own deflate (version 1.2.8, level 6, default strategy, 32 KiB
//! window), reproduced byte for byte. The low-level PDFContext API compresses
//! streams with this so its output matches what pdf-lib's users and tests
//! expect from the zlib algorithm exactly: same blocks, same matches, same
//! Huffman trees. Everything else in bm-pdf uses the faster encoders in
//! filters.zig, whose output differs but decodes to the same bytes.
//!
//! The structure follows zlib's deflate.c (deflate_slow, longest_match,
//! fill_window) and trees.c (build_tree, gen_bitlen, gen_codes, scan_tree,
//! send_tree, _tr_flush_block). Window contents beyond the lookahead,
//! including stale bytes left by sliding, take part in match comparisons, so
//! the window is kept exactly as zlib keeps it.
const std = @import("std");
const Allocator = std.mem.Allocator;

const w_bits = 15;
const w_size = 1 << w_bits;
const w_mask = w_size - 1;
const window_size = 2 * w_size;
const hash_bits = 15; // memLevel 8 + 7
const hash_size = 1 << hash_bits;
const hash_mask = hash_size - 1;
const hash_shift = (hash_bits + min_match - 1) / min_match;
const lit_bufsize = 1 << (8 + 6); // memLevel 8

const min_match = 3;
const max_match = 258;
const min_lookahead = max_match + min_match + 1;
const max_dist = w_size - min_lookahead;
const too_far = 4096;

// Level 6 of zlib's configuration table.
const good_length = 8;
const max_lazy = 16;
const nice_length = 128;
const max_chain = 128;

const length_codes = 29;
const literals = 256;
const l_codes = literals + 1 + length_codes;
const d_codes = 30;
const bl_codes = 19;
const heap_size = 2 * l_codes + 1;
const max_bits = 15;
const max_bl_bits = 7;
const end_block = 256;
const rep_3_6 = 16;
const repz_3_10 = 17;
const repz_11_138 = 18;

const extra_lbits = [length_codes]u8{ 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0 };
const extra_dbits = [d_codes]u8{ 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13 };
const extra_blbits = [bl_codes]u8{ 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 3, 7 };
const bl_order = [bl_codes]u8{ 16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15 };

/// A Huffman tree as zlib stores it: per symbol a frequency (later the
/// code) and a length (during construction, the parent node).
const Node = struct { freq: u16 = 0, len: u16 = 0 };

const Tables = struct {
    static_ltree: [l_codes + 2]Node,
    static_dtree: [d_codes]Node,
    dist_code: [512]u8,
    length_code: [max_match - min_match + 1]u8,
    base_length: [length_codes]u16,
    base_dist: [d_codes]u16,
};

const tables: Tables = blk: {
    @setEvalBranchQuota(100_000);
    var t: Tables = undefined;
    var length: usize = 0;
    var code: usize = 0;
    while (code < length_codes - 1) : (code += 1) {
        t.base_length[code] = length;
        for (0..@as(usize, 1) << extra_lbits[code]) |_| {
            t.length_code[length] = code;
            length += 1;
        }
    }
    t.length_code[length - 1] = code;
    var dist: usize = 0;
    code = 0;
    while (code < 16) : (code += 1) {
        t.base_dist[code] = dist;
        for (0..@as(usize, 1) << extra_dbits[code]) |_| {
            t.dist_code[dist] = code;
            dist += 1;
        }
    }
    dist >>= 7;
    while (code < d_codes) : (code += 1) {
        t.base_dist[code] = dist << 7;
        for (0..@as(usize, 1) << (extra_dbits[code] - 7)) |_| {
            t.dist_code[256 + dist] = code;
            dist += 1;
        }
    }
    var bl_count: [max_bits + 1]u16 = @splat(0);
    for (&t.static_ltree, 0..) |*node, n| {
        const len: u16 = if (n <= 143) 8 else if (n <= 255) 9 else if (n <= 279) 7 else 8;
        node.* = .{ .len = len };
        bl_count[len] += 1;
    }
    genCodes(&t.static_ltree, l_codes + 1, &bl_count);
    for (&t.static_dtree, 0..) |*node, n| node.* = .{ .freq = bitReverse(n, 5), .len = 5 };
    break :blk t;
};

const StaticDesc = struct { tree: ?[]const Node, extra_bits: []const u8, extra_base: usize, elems: usize, max_length: u16 };

const static_l_desc: StaticDesc = .{ .tree = &tables.static_ltree, .extra_bits = &extra_lbits, .extra_base = literals + 1, .elems = l_codes, .max_length = max_bits };
const static_d_desc: StaticDesc = .{ .tree = &tables.static_dtree, .extra_bits = &extra_dbits, .extra_base = 0, .elems = d_codes, .max_length = max_bits };
const static_bl_desc: StaticDesc = .{ .tree = null, .extra_bits = &extra_blbits, .extra_base = 0, .elems = bl_codes, .max_length = max_bl_bits };

fn bitReverse(code: usize, len: usize) u16 {
    var value = code;
    var result: usize = 0;
    for (0..len) |_| {
        result = (result << 1) | (value & 1);
        value >>= 1;
    }
    return @intCast(result);
}

fn genCodes(tree: []Node, max_code: usize, bl_count: []const u16) void {
    var next_code: [max_bits + 1]u16 = undefined;
    var code: u32 = 0;
    for (1..max_bits + 1) |bits| {
        code = (code + bl_count[bits - 1]) << 1;
        next_code[bits] = @truncate(code);
    }
    for (tree[0 .. max_code + 1]) |*node| {
        if (node.len == 0) continue;
        node.freq = bitReverse(next_code[node.len], node.len);
        next_code[node.len] +%= 1;
    }
}

fn distCode(dist: usize) u8 {
    return if (dist < 256) tables.dist_code[dist] else tables.dist_code[256 + (dist >> 7)];
}

const State = struct {
    input: []const u8,
    next_in: usize = 0,
    output: std.ArrayList(u8),
    allocator: Allocator,

    window: []u8,
    prev: []u16,
    head: []u16,
    ins_h: usize = 0,
    block_start: isize = 0,
    match_length: usize = min_match - 1,
    prev_match: isize = 0,
    match_available: bool = false,
    strstart: usize = 0,
    match_start: isize = 0,
    lookahead: usize = 0,
    prev_length: usize = min_match - 1,
    insert: usize = 0,

    dyn_ltree: [heap_size]Node = @splat(.{}),
    dyn_dtree: [2 * d_codes + 1]Node = @splat(.{}),
    bl_tree: [2 * bl_codes + 1]Node = @splat(.{}),
    l_max_code: usize = 0,
    d_max_code: usize = 0,
    bl_max_code: usize = 0,
    bl_count: [max_bits + 1]u16 = undefined,
    heap: [2 * l_codes + 1]usize = undefined,
    heap_len: usize = 0,
    heap_max: usize = 0,
    depth: [2 * l_codes + 1]u8 = @splat(0),
    sym_dist: []u16,
    sym_lc: []u8,
    last_lit: usize = 0,
    opt_len: isize = 0,
    static_len: isize = 0,
    bi_buf: u32 = 0,
    bi_valid: u5 = 0,

    fn putByte(s: *State, byte: u8) !void {
        try s.output.append(s.allocator, byte);
    }

    fn putShort(s: *State, value: u32) !void {
        try s.putByte(@truncate(value));
        try s.putByte(@truncate(value >> 8));
    }

    fn sendBits(s: *State, value: u32, length: u5) !void {
        if (@as(u32, s.bi_valid) > 16 - @as(u32, length)) {
            s.bi_buf |= (value << s.bi_valid) & 0xffff;
            try s.putShort(s.bi_buf);
            s.bi_buf = value >> @intCast(16 - @as(u32, s.bi_valid));
            s.bi_valid = @intCast(@as(u32, s.bi_valid) + length - 16);
        } else {
            s.bi_buf |= (value << s.bi_valid) & 0xffff;
            s.bi_valid += length;
        }
    }

    fn sendCode(s: *State, code: usize, tree: []const Node) !void {
        try s.sendBits(tree[code].freq, @intCast(tree[code].len));
    }

    fn biWindup(s: *State) !void {
        if (s.bi_valid > 8) {
            try s.putShort(s.bi_buf);
        } else if (s.bi_valid > 0) {
            try s.putByte(@truncate(s.bi_buf));
        }
        s.bi_buf = 0;
        s.bi_valid = 0;
    }

    fn initBlock(s: *State) void {
        for (s.dyn_ltree[0..l_codes]) |*node| node.freq = 0;
        for (s.dyn_dtree[0..d_codes]) |*node| node.freq = 0;
        for (s.bl_tree[0..bl_codes]) |*node| node.freq = 0;
        s.dyn_ltree[end_block].freq = 1;
        s.opt_len = 0;
        s.static_len = 0;
        s.last_lit = 0;
    }

    fn smaller(s: *const State, tree: []const Node, n: usize, m: usize) bool {
        return tree[n].freq < tree[m].freq or (tree[n].freq == tree[m].freq and s.depth[n] <= s.depth[m]);
    }

    fn pqDownHeap(s: *State, tree: []const Node, start: usize) void {
        var k = start;
        const v = s.heap[k];
        var j = k << 1;
        while (j <= s.heap_len) {
            if (j < s.heap_len and s.smaller(tree, s.heap[j + 1], s.heap[j])) j += 1;
            if (s.smaller(tree, v, s.heap[j])) break;
            s.heap[k] = s.heap[j];
            k = j;
            j <<= 1;
        }
        s.heap[k] = v;
    }

    fn genBitlen(s: *State, tree: []Node, max_code: usize, desc: *const StaticDesc) void {
        @memset(&s.bl_count, 0);
        tree[s.heap[s.heap_max]].len = 0; // the root
        var overflow: usize = 0;
        var h = s.heap_max + 1;
        while (h < heap_size) : (h += 1) {
            const n = s.heap[h];
            var bits = tree[tree[n].len].len + 1;
            if (bits > desc.max_length) {
                bits = desc.max_length;
                overflow += 1;
            }
            tree[n].len = bits;
            if (n > max_code) continue; // not a leaf
            s.bl_count[bits] += 1;
            const xbits: isize = if (n >= desc.extra_base) desc.extra_bits[n - desc.extra_base] else 0;
            const f: isize = tree[n].freq;
            s.opt_len += f * (@as(isize, bits) + xbits);
            if (desc.tree) |stree| s.static_len += f * (@as(isize, stree[n].len) + xbits);
        }
        if (overflow == 0) return;
        while (true) {
            var bits = desc.max_length - 1;
            while (s.bl_count[bits] == 0) bits -= 1;
            s.bl_count[bits] -= 1;
            s.bl_count[bits + 1] += 2;
            s.bl_count[desc.max_length] -= 1;
            if (overflow <= 2) break;
            overflow -= 2;
        }
        var bits: u16 = desc.max_length;
        while (bits != 0) : (bits -= 1) {
            var n = s.bl_count[bits];
            while (n != 0) {
                h -= 1;
                const m = s.heap[h];
                if (m > max_code) continue;
                if (tree[m].len != bits) {
                    s.opt_len += (@as(isize, bits) - @as(isize, tree[m].len)) * @as(isize, tree[m].freq);
                    tree[m].len = bits;
                }
                n -= 1;
            }
        }
    }

    /// Builds a tree's code lengths and codes; returns its largest code with
    /// a nonzero frequency.
    fn buildTree(s: *State, tree: []Node, desc: *const StaticDesc) usize {
        var max_code: isize = -1;
        s.heap_len = 0;
        s.heap_max = heap_size;
        for (0..desc.elems) |n| {
            if (tree[n].freq != 0) {
                s.heap_len += 1;
                s.heap[s.heap_len] = n;
                max_code = @intCast(n);
                s.depth[n] = 0;
            } else {
                tree[n].len = 0;
            }
        }
        // At least two codes of nonzero frequency, so a code is never empty.
        while (s.heap_len < 2) {
            const node: usize = if (max_code < 2) blk: {
                max_code += 1;
                break :blk @intCast(max_code);
            } else 0;
            s.heap_len += 1;
            s.heap[s.heap_len] = node;
            tree[node].freq = 1;
            s.depth[node] = 0;
            s.opt_len -= 1;
            if (desc.tree) |stree| s.static_len -= stree[node].len;
        }
        const max: usize = @intCast(max_code);
        var n = s.heap_len / 2;
        while (n >= 1) : (n -= 1) s.pqDownHeap(tree, n);
        var node = desc.elems;
        while (true) {
            const first = s.heap[1];
            s.heap[1] = s.heap[s.heap_len];
            s.heap_len -= 1;
            s.pqDownHeap(tree, 1);
            const second = s.heap[1];
            s.heap_max -= 1;
            s.heap[s.heap_max] = first;
            s.heap_max -= 1;
            s.heap[s.heap_max] = second;
            tree[node].freq = tree[first].freq +% tree[second].freq;
            s.depth[node] = @max(s.depth[first], s.depth[second]) + 1;
            tree[first].len = @intCast(node);
            tree[second].len = @intCast(node);
            s.heap[1] = node;
            node += 1;
            s.pqDownHeap(tree, 1);
            if (s.heap_len < 2) break;
        }
        s.heap_max -= 1;
        s.heap[s.heap_max] = s.heap[1];
        s.genBitlen(tree, max, desc);
        genCodes(tree, max, &s.bl_count);
        return max;
    }

    /// Run-length structure of a tree's code lengths: counted (`send` false)
    /// into bl_tree, or sent with it.
    fn walkTree(s: *State, tree: []Node, max_code: usize, comptime send: bool) !void {
        var prevlen: i32 = -1;
        var nextlen: i32 = tree[0].len;
        var count: u32 = 0;
        var max_count: u32 = 7;
        var min_count: u32 = 4;
        if (nextlen == 0) {
            max_count = 138;
            min_count = 3;
        }
        if (!send) tree[max_code + 1].len = 0xffff; // guard
        for (0..max_code + 1) |n| {
            const curlen = nextlen;
            nextlen = tree[n + 1].len;
            count += 1;
            if (count < max_count and curlen == nextlen) {
                continue;
            } else if (count < min_count) {
                if (send) {
                    while (count != 0) : (count -= 1) try s.sendCode(@intCast(curlen), &s.bl_tree);
                } else s.bl_tree[@intCast(curlen)].freq += @intCast(count);
            } else if (curlen != 0) {
                if (curlen != prevlen) {
                    if (send) {
                        try s.sendCode(@intCast(curlen), &s.bl_tree);
                        count -= 1;
                    } else s.bl_tree[@intCast(curlen)].freq += 1;
                }
                if (send) {
                    try s.sendCode(rep_3_6, &s.bl_tree);
                    try s.sendBits(count - 3, 2);
                } else s.bl_tree[rep_3_6].freq += 1;
            } else if (count <= 10) {
                if (send) {
                    try s.sendCode(repz_3_10, &s.bl_tree);
                    try s.sendBits(count - 3, 3);
                } else s.bl_tree[repz_3_10].freq += 1;
            } else {
                if (send) {
                    try s.sendCode(repz_11_138, &s.bl_tree);
                    try s.sendBits(count - 11, 7);
                } else s.bl_tree[repz_11_138].freq += 1;
            }
            count = 0;
            prevlen = curlen;
            if (nextlen == 0) {
                max_count = 138;
                min_count = 3;
            } else if (curlen == nextlen) {
                max_count = 6;
                min_count = 3;
            } else {
                max_count = 7;
                min_count = 4;
            }
        }
    }

    fn buildBlTree(s: *State) !usize {
        try s.walkTree(&s.dyn_ltree, s.l_max_code, false);
        try s.walkTree(&s.dyn_dtree, s.d_max_code, false);
        s.bl_max_code = s.buildTree(&s.bl_tree, &static_bl_desc);
        var max_blindex: usize = bl_codes - 1;
        while (max_blindex >= 3) : (max_blindex -= 1) {
            if (s.bl_tree[bl_order[max_blindex]].len != 0) break;
        }
        s.opt_len += 3 * (@as(isize, @intCast(max_blindex)) + 1) + 5 + 5 + 4;
        return max_blindex;
    }

    fn compressBlock(s: *State, ltree: []const Node, dtree: []const Node) !void {
        for (s.sym_dist[0..s.last_lit], s.sym_lc[0..s.last_lit]) |stored_dist, stored_lc| {
            if (stored_dist == 0) {
                try s.sendCode(stored_lc, ltree);
                continue;
            }
            var lc: u32 = stored_lc;
            var code: usize = tables.length_code[lc];
            try s.sendCode(code + literals + 1, ltree);
            var extra: u5 = @intCast(extra_lbits[code]);
            if (extra != 0) {
                lc -= tables.base_length[code];
                try s.sendBits(lc, extra);
            }
            var dist: u32 = stored_dist - 1;
            code = distCode(dist);
            try s.sendCode(code, dtree);
            extra = @intCast(extra_dbits[code]);
            if (extra != 0) {
                dist -= tables.base_dist[code];
                try s.sendBits(dist, extra);
            }
        }
        try s.sendCode(end_block, ltree);
    }

    /// zlib's _tr_flush_block: the block as stored, static or dynamic,
    /// whichever is smallest. `buf` is null when the block's bytes are no
    /// longer all in the window.
    fn flushBlock(s: *State, buf: ?usize, stored_len: usize, last: bool) !void {
        s.l_max_code = s.buildTree(&s.dyn_ltree, &static_l_desc);
        s.d_max_code = s.buildTree(&s.dyn_dtree, &static_d_desc);
        const max_blindex = try s.buildBlTree();
        var opt_lenb: usize = @intCast((s.opt_len + 3 + 7) >> 3);
        const static_lenb: usize = @intCast((s.static_len + 3 + 7) >> 3);
        if (static_lenb <= opt_lenb) opt_lenb = static_lenb;
        const last_bit: u32 = @intFromBool(last);
        if (stored_len + 4 <= opt_lenb and buf != null) {
            try s.sendBits(last_bit, 3);
            try s.biWindup();
            try s.putShort(@truncate(stored_len));
            try s.putShort(~@as(u32, @truncate(stored_len)));
            try s.output.appendSlice(s.allocator, s.window[buf.? .. buf.? + stored_len]);
        } else if (static_lenb == opt_lenb) {
            try s.sendBits((1 << 1) + last_bit, 3);
            try s.compressBlock(&tables.static_ltree, &tables.static_dtree);
        } else {
            try s.sendBits((2 << 1) + last_bit, 3);
            const lcodes = s.l_max_code + 1;
            const dcodes = s.d_max_code + 1;
            const blcodes = max_blindex + 1;
            try s.sendBits(@intCast(lcodes - 257), 5);
            try s.sendBits(@intCast(dcodes - 1), 5);
            try s.sendBits(@intCast(blcodes - 4), 4);
            for (bl_order[0..blcodes]) |symbol| try s.sendBits(s.bl_tree[symbol].len, 3);
            try s.walkTree(&s.dyn_ltree, lcodes - 1, true);
            try s.walkTree(&s.dyn_dtree, dcodes - 1, true);
            try s.compressBlock(&s.dyn_ltree, &s.dyn_dtree);
        }
        s.initBlock();
        if (last) try s.biWindup();
    }

    fn flushBlockOnly(s: *State, last: bool) !void {
        const buf: ?usize = if (s.block_start >= 0) @intCast(s.block_start) else null;
        try s.flushBlock(buf, @intCast(@as(isize, @intCast(s.strstart)) - s.block_start), last);
        s.block_start = @intCast(s.strstart);
    }

    fn tally(s: *State, dist: usize, lc: usize) bool {
        s.sym_dist[s.last_lit] = @intCast(dist);
        s.sym_lc[s.last_lit] = @truncate(lc);
        s.last_lit += 1;
        if (dist == 0) {
            s.dyn_ltree[lc].freq += 1;
        } else {
            s.dyn_ltree[@as(usize, tables.length_code[lc]) + literals + 1].freq += 1;
            s.dyn_dtree[distCode(dist - 1)].freq += 1;
        }
        return s.last_lit == lit_bufsize - 1;
    }

    fn updateHash(s: *State, byte: u8) void {
        s.ins_h = ((s.ins_h << hash_shift) ^ byte) & hash_mask;
    }

    /// Inserts the string at strstart into the hash table; returns the
    /// previous head of its chain.
    fn insertString(s: *State) usize {
        s.updateHash(s.window[s.strstart + min_match - 1]);
        const hash_head = s.head[s.ins_h];
        s.prev[s.strstart & w_mask] = hash_head;
        s.head[s.ins_h] = @intCast(s.strstart);
        return hash_head;
    }

    fn fillWindow(s: *State) void {
        while (true) {
            var more = window_size - s.lookahead - s.strstart;
            if (s.strstart >= w_size + max_dist) {
                @memcpy(s.window[0..w_size], s.window[w_size..window_size]);
                s.match_start -= w_size;
                s.strstart -= w_size;
                s.block_start -= w_size;
                for (s.head) |*m| m.* = if (m.* >= w_size) m.* - w_size else 0;
                for (s.prev) |*m| m.* = if (m.* >= w_size) m.* - w_size else 0;
                more += w_size;
            }
            const available = s.input.len - s.next_in;
            if (available == 0) break;
            const n = @min(available, more);
            const start = s.strstart + s.lookahead;
            @memcpy(s.window[start .. start + n], s.input[s.next_in .. s.next_in + n]);
            s.next_in += n;
            s.lookahead += n;
            if (s.lookahead + s.insert >= min_match) {
                var str = s.strstart - s.insert;
                s.ins_h = s.window[str];
                s.updateHash(s.window[str + 1]);
                while (s.insert != 0) {
                    s.updateHash(s.window[str + min_match - 1]);
                    s.prev[str & w_mask] = s.head[s.ins_h];
                    s.head[s.ins_h] = @intCast(str);
                    str += 1;
                    s.insert -= 1;
                    if (s.lookahead + s.insert < min_match) break;
                }
            }
            if (!(s.lookahead < min_lookahead and s.next_in < s.input.len)) break;
        }
    }

    fn longestMatch(s: *State, start_match: usize) usize {
        var chain_length: usize = max_chain;
        const scan_start = s.strstart;
        var best_len = s.prev_length;
        var nice_match: usize = nice_length;
        const limit: usize = if (s.strstart > max_dist) s.strstart - max_dist else 0;
        const win = s.window;
        const strend = s.strstart + max_match;
        var scan_end1 = win[scan_start + best_len - 1];
        var scan_end = win[scan_start + best_len];
        if (s.prev_length >= good_length) chain_length >>= 2;
        if (nice_match > s.lookahead) nice_match = s.lookahead;
        var cur_match = start_match;
        while (true) {
            var match = cur_match;
            if (win[match + best_len] == scan_end and win[match + best_len - 1] == scan_end1 and
                win[match] == win[scan_start] and win[match + 1] == win[scan_start + 1])
            {
                var scan = scan_start + 2;
                match += 2;
                // zlib compares up to strend in steps of 8 from scan+3.
                while (true) {
                    var equal = true;
                    for (0..8) |_| {
                        scan += 1;
                        match += 1;
                        if (win[scan] != win[match]) {
                            equal = false;
                            break;
                        }
                    }
                    if (!equal or scan >= strend) break;
                }
                const len = max_match - (strend - scan);
                if (len > best_len) {
                    s.match_start = @intCast(cur_match);
                    best_len = len;
                    if (len >= nice_match) break;
                    scan_end1 = win[scan_start + best_len - 1];
                    scan_end = win[scan_start + best_len];
                }
            }
            cur_match = s.prev[cur_match & w_mask];
            if (cur_match <= limit) break;
            chain_length -= 1;
            if (chain_length == 0) break;
        }
        return @min(best_len, s.lookahead);
    }

    fn deflateSlow(s: *State) !void {
        while (true) {
            if (s.lookahead < min_lookahead) {
                s.fillWindow();
                if (s.lookahead == 0) break;
            }
            var hash_head: usize = 0;
            if (s.lookahead >= min_match) hash_head = s.insertString();
            s.prev_length = s.match_length;
            s.prev_match = s.match_start;
            s.match_length = min_match - 1;
            if (hash_head != 0 and s.prev_length < max_lazy and s.strstart - hash_head <= max_dist) {
                s.match_length = s.longestMatch(hash_head);
                if (s.match_length == min_match and @as(isize, @intCast(s.strstart)) - s.match_start > too_far) {
                    s.match_length = min_match - 1;
                }
            }
            if (s.prev_length >= min_match and s.match_length <= s.prev_length) {
                const max_insert = s.strstart + s.lookahead - min_match;
                const dist: usize = @intCast(@as(isize, @intCast(s.strstart)) - 1 - s.prev_match);
                const bflush = s.tally(dist, s.prev_length - min_match);
                s.lookahead -= s.prev_length - 1;
                s.prev_length -= 2;
                while (true) {
                    s.strstart += 1;
                    if (s.strstart <= max_insert) _ = s.insertString();
                    s.prev_length -= 1;
                    if (s.prev_length == 0) break;
                }
                s.match_available = false;
                s.match_length = min_match - 1;
                s.strstart += 1;
                if (bflush) try s.flushBlockOnly(false);
            } else if (s.match_available) {
                if (s.tally(0, s.window[s.strstart - 1])) try s.flushBlockOnly(false);
                s.strstart += 1;
                s.lookahead -= 1;
            } else {
                s.match_available = true;
                s.strstart += 1;
                s.lookahead -= 1;
            }
        }
        if (s.match_available) {
            _ = s.tally(0, s.window[s.strstart - 1]);
            s.match_available = false;
        }
        s.insert = @min(s.strstart, min_match - 1);
        try s.flushBlockOnly(true);
    }
};

/// `input` as a zlib stream, identical to zlib 1.2.8's `compress2` at level 6.
pub fn compress(allocator: Allocator, temporary: Allocator, input: []const u8) ![]u8 {
    const s = try temporary.create(State);
    defer temporary.destroy(s);
    const window = try temporary.alloc(u8, window_size);
    defer temporary.free(window);
    @memset(window, 0);
    const prev = try temporary.alloc(u16, w_size);
    defer temporary.free(prev);
    @memset(prev, 0);
    const head = try temporary.alloc(u16, hash_size);
    defer temporary.free(head);
    @memset(head, 0);
    const sym_dist = try temporary.alloc(u16, lit_bufsize);
    defer temporary.free(sym_dist);
    const sym_lc = try temporary.alloc(u8, lit_bufsize);
    defer temporary.free(sym_lc);
    s.* = .{ .input = input, .output = .empty, .allocator = allocator, .window = window, .prev = prev, .head = head, .sym_dist = sym_dist, .sym_lc = sym_lc };
    errdefer s.output.deinit(allocator);
    try s.output.ensureTotalCapacity(allocator, input.len / 2 + 64);
    s.initBlock();
    try s.output.appendSlice(allocator, &.{ 0x78, 0x9c });
    try s.deflateSlow();
    const adler = std.hash.Adler32.hash(input);
    try s.output.appendSlice(allocator, &std.mem.toBytes(std.mem.nativeToBig(u32, adler)));
    return s.output.toOwnedSlice(allocator);
}
