const std = @import("std");
const unaligned = @import("unaligned.zig");
const Allocator = std.mem.Allocator;
const Writer = std.Io.Writer;
pub const parser = @import("parser.zig");
pub const huge_pages = @import("huge_pages.zig");
const Copier = @import("copier.zig").Copier;

fn sameAllocator(a: Allocator, b: Allocator) bool {
    return a.ptr == b.ptr and a.vtable == b.vtable;
}
const graphics = @import("graphics.zig");
const svg = @import("svg.zig");
const annotations = @import("annotations.zig");
const standard_fonts = @import("standard_fonts.zig");
pub const image_codec = @import("images.zig");
pub const custom_fonts = @import("custom_fonts.zig");
pub const forms = @import("forms.zig");
pub const checkbox_appearance = @import("checkbox_appearance.zig");
pub const text_appearance = @import("text_appearance.zig");
const image_appearance = @import("image_appearance.zig");
const metadata = @import("metadata.zig");
pub const viewer_preferences = @import("viewer_preferences.zig");
pub const object_bridge = @import("object_bridge.zig");
pub const document_assets = @import("document_assets.zig");
pub const embedded_pages = @import("embedded_pages.zig");
pub const text_layout = @import("text_layout.zig");

test {
    _ = @import("objects.zig");
    _ = @import("parser.zig");
    _ = @import("huge_pages.zig");
    _ = @import("warm_pool.zig");
    _ = @import("prefetch.zig");
    _ = @import("arena.zig");
    _ = @import("text_layout.zig");
    _ = @import("saved_blocks.zig");
    _ = @import("deflate_small.zig");
    _ = @import("unaligned.zig");
    _ = @import("filters.zig");
    _ = @import("inflate.zig");
    _ = @import("svg.zig");
    _ = @import("number_format.zig");
    _ = @import("standard_fonts.zig");
    _ = @import("text_utils.zig");
    _ = @import("container_format.zig");
    _ = @import("reader_blocks.zig");
    _ = @import("lzw_reader.zig");
    _ = @import("flate_reader.zig");
    _ = @import("document_format.zig");
    _ = @import("xref_stream.zig");
}

pub const fonts = standard_fonts.names;
pub const ContextScalarKind = enum { Missing, Unsupported, Boolean, Number, Name, Literal, Hex, Reference, Null, Array, Dictionary, Stream };
pub const ContextScalar = struct { kind: ContextScalarKind = .Missing, flag: bool = false, number: f64 = 0, reference: parser.Ref = .{ .id = 0 }, data: []const u8 = "" };
pub const ContextNode = struct { value: ContextScalar, count: usize = 0 };

pub fn freeContextNodes(allocator: Allocator, nodes: []ContextNode) void {
    for (nodes) |node| allocator.free(node.value.data);
    allocator.free(nodes);
}
const alias_start: u32 = 0x80000000;
const FontAlias = struct { standard: u32, name: []u8, reference: parser.Ref };
const WidgetAppearance = union(enum) { checkbox, radio: []const u8, text: text_appearance.Layout, push: text_appearance.ButtonLayout };

pub const Size = struct { width: f64, height: f64 };
pub const Box = struct { x: f64, y: f64, width: f64, height: f64 };
pub const Color = graphics.Color;
const N = @import("number_format.zig").number;
pub const TextOptions = struct {
    x: f64 = 0,
    y: f64 = 0,
    size: f64 = 24,
    font: u32 = 4,
    color: Color = .{},
    line_height: f64 = 24,
    rotate: f64 = 0,
    x_skew: f64 = 0,
    y_skew: f64 = 0,
    opacity: ?f64 = null,
    blend_mode: ?graphics.Blend = null,
    max_width: ?f64 = null,
    word_breaks: []const []const u8 = &.{" "},
};
pub const RectangleOptions = struct {
    x: f64 = 0,
    y: f64 = 0,
    width: f64 = 150,
    height: f64 = 100,
    color: ?Color = null,
    border_color: ?Color = null,
    border_width: f64 = 0,
    rotate: f64 = 0,
    x_skew: f64 = 0,
    y_skew: f64 = 0,
    opacity: ?f64 = null,
    border_opacity: ?f64 = null,
    blend_mode: ?graphics.Blend = null,
    border_dash_array: []const f64 = &.{},
    border_dash_phase: f64 = 0,
    border_line_cap: ?u32 = null,
};
pub const LineOptions = struct {
    start: struct { x: f64, y: f64 },
    end: struct { x: f64, y: f64 },
    thickness: f64 = 1,
    color: Color = .{},
    opacity: ?f64 = null,
    blend_mode: ?graphics.Blend = null,
    dash_array: []const f64 = &.{},
    dash_phase: f64 = 0,
    line_cap: ?u32 = null,
};

pub const ImageInfo = struct { id: u32, width: u32, height: u32 };
pub const ImageOptions = struct {
    x: f64 = 0,
    y: f64 = 0,
    width: ?f64 = null,
    height: ?f64 = null,
    rotate: f64 = 0,
    x_skew: f64 = 0,
    y_skew: f64 = 0,
    opacity: ?f64 = null,
    blend_mode: ?graphics.Blend = null,
};

const Page = struct {
    id: u32,
    size: Size,
    rotation: i32 = 0,
    /// Whether the page has its own /Rotate; without one it reads the page
    /// tree's (as /Rotate is inheritable).
    own_rotation: bool = false,
    contents: std.ArrayList(u8) = .empty,
    original: ?parser.Object = null,
    form_annots: ?parser.Object = null,
    form_xobjects: ?parser.Object = null,
    reference: ?parser.Ref = null,
    origin: [2]f64 = .{ 0, 0 },
    font_prefix: []const u8 = "F",
    state_prefix: []const u8 = "GS",
    states: std.ArrayList(graphics.State) = .empty,
    boxes: [4]?Box = @splat(null),
    boundaries: std.ArrayList(usize) = .empty,
    transforms: std.ArrayList(ContentTransform) = .empty,
    image_prefix: []const u8 = "Im",
    prefixes_pending: bool = false,
    image_ids: std.ArrayList(u32) = .empty,
    embedded_ids: std.ArrayList(u32) = .empty,
    // Fonts selected with setFont: listed in the page resources even when no
    // drawn text uses them yet, as pdf-lib does.
    selected_fonts: std.ArrayList(u32) = .empty,
    /// For a page copied unchanged from a source page: see CopiedPage.
    copied_text: ?*const CopiedPage = null,
};

/// A copied page written from its source text (with the new /Parent)
/// instead of being rebuilt, while it is as copied: the same dictionary,
/// geometry and object, nothing drawn or added. The page then saves as
/// the source page with its references renumbered, which is what the
/// rebuilt dictionary holds too.
const CopiedPage = struct {
    template: *const parser.Source.Template,
    /// The copy's references, one per template reference; `parent` is the
    /// index of the /Parent one, filled in on save.
    references: []const parser.Ref,
    parent: usize,
    original: []const parser.objects.Entry,
    reference: parser.Ref,
    size: Size,
    origin: [2]f64,
    rotation: i32,
    boxes: [4]?Box,

    fn applies(self: *const CopiedPage, page: *const Page) bool {
        const original = page.original orelse return false;
        if (original != .dictionary or original.dictionary.ptr != self.original.ptr or original.dictionary.len != self.original.len) return false;
        const reference = page.reference orelse return false;
        if (reference.id != self.reference.id or reference.generation != self.reference.generation) return false;
        if (page.form_annots != null or page.form_xobjects != null) return false;
        if (page.contents.items.len != 0 or page.states.items.len != 0 or page.boundaries.items.len != 0 or page.transforms.items.len != 0) return false;
        if (page.image_ids.items.len != 0 or page.embedded_ids.items.len != 0 or page.selected_fonts.items.len != 0) return false;
        if (page.rotation != self.rotation or !std.meta.eql(page.size, self.size) or !std.meta.eql(page.origin, self.origin)) return false;
        for (page.boxes, self.boxes) |left, right| {
            if ((left == null) != (right == null)) return false;
            if (left) |box| if (!std.meta.eql(box, right.?)) return false;
        }
        return true;
    }

    /// The page's text with `parent` as its /Parent.
    fn copied(self: *const CopiedPage, allocator: Allocator, parent: parser.Ref) !*const parser.Snapshot.Copied {
        const references = try allocator.dupe(parser.Ref, self.references);
        references[self.parent] = parent;
        const result = try allocator.create(parser.Snapshot.Copied);
        result.* = .{ .template = self.template, .references = references };
        return result;
    }
};

const graph_synthetic_base: u32 = 1 << 30;
const GraphView = struct {
    arena: @import("arena.zig").Arena,
    graph: parser.Snapshot,
    /// The page tree's reference and each page's (by page id) in the view.
    tree: parser.Ref = .{ .id = 0 },
    pages: std.AutoHashMapUnmanaged(u32, parser.Object) = .empty,
};

fn withoutSynthetic(allocator: Allocator, value: parser.Object) !parser.Object {
    switch (value) {
        .dictionary => |entries| {
            var kept: std.ArrayList(parser.objects.Entry) = .empty;
            for (entries) |entry| {
                if (entry.value == .reference and entry.value.reference.id >= graph_synthetic_base) continue;
                try kept.append(allocator, .{ .key = entry.key, .value = try withoutSynthetic(allocator, entry.value) });
            }
            return .{ .dictionary = try kept.toOwnedSlice(allocator) };
        },
        .array => |values| {
            const copy = try allocator.alloc(parser.Object, values.len);
            for (values, copy) |item, *target| target.* = try withoutSynthetic(allocator, item);
            return .{ .array = copy };
        },
        else => return value,
    }
}

fn boxFromObject(value: parser.Object) !Box {
    if (value != .array or value.array.len != 4) return error.InvalidPageBox;
    var numbers: [4]f64 = undefined;
    for (value.array, &numbers) |item, *number| number.* = switch (item) {
        .integer => |integer| @floatFromInt(integer),
        .real => |real| real,
        else => return error.InvalidPageBox,
    };
    return .{ .x = @min(numbers[0], numbers[2]), .y = @min(numbers[1], numbers[3]), .width = @abs(numbers[2] - numbers[0]), .height = @abs(numbers[3] - numbers[1]) };
}

const ContentTransform = struct { segment: usize, matrix: [6]f64 };
const AnnotationTransform = struct { page: u32, horizontal: f64, vertical: f64 };
const box_keys = [_][]const u8{ "CropBox", "BleedBox", "TrimBox", "ArtBox" };

const ImportBatch = struct {
    arena: @import("arena.zig").Arena,
    graph: parser.Snapshot,
    removed: parser.IdMap(void) = .empty,
};

/// The source graph merged with the first `applied` import batches. Batches
/// are only ever appended, so later calls merge just the new ones instead of
/// rebuilding the whole graph (which made bulk form edits quadratic).
/// A parsed copy of the document as saved at one JS-side mutation version
/// (`token`), reused by consecutive copyPages calls while nothing changed.
const CopySource = struct {
    arena: @import("arena.zig").Arena,
    document: Document,
    token: u64,
};

const ContextCopy = struct {
    references: parser.RefTable(parser.Ref) = .empty,
    /// The document the session copies from (see setContextCopySource).
    donor: ?*Document = null,
    /// The import batch the session last wrote.
    batch: ?*ImportBatch = null,
};

/// Which copy a suspended copy is, and the state it was numbered in: a
/// retry resumes it only when all of this is unchanged.
const SuspendKey = struct {
    session: u32,
    root: parser.Ref,
    page: bool,
    donor: *Document,
    donor_token: u64,
    donor_views: u64,
};

/// A copy that reached objects the donor's JS context lent out, numbered
/// but not copied while JS checks those objects (Document.suspended_copy).
const SuspendedCopy = struct {
    key: SuspendKey,
    first_number: u32,
    /// context_max_id after the numbering.
    numbered_to: u32,
    pending: std.ArrayList(ContextCopier.Pending) = .empty,
    /// The numbered objects (map entries to remove when undone).
    visited: std.ArrayList(parser.Ref) = .empty,
    /// copyPage: the references in the page's entries.
    found: std.ArrayList(parser.Ref) = .empty,

    fn deinit(self: *SuspendedCopy, allocator: Allocator) void {
        self.pending.deinit(allocator);
        self.visited.deinit(allocator);
        self.found.deinit(allocator);
    }
};

/// See Document.copyContextObject.
const ContextCopier = struct {
    donor: *Document,
    target: *Document,
    batch: *ImportBatch,
    references: *parser.RefTable(parser.Ref),
    shared: ?*parser.Source,
    /// Copy objects the donor's JS context has lent out without asking.
    checked: bool = true,
    /// The object being copied is the donor file's own (see readOwned).
    from_source: bool = false,
    /// copyPage: where pageEntries records the ancestors it reads.
    ancestors: ?*std.ArrayList(parser.Ref) = null,
    /// False while walking a value the parser found free of page-tree
    /// dictionaries: no dictionary in it is a page.
    pages_possible: bool = true,
    /// When an unchecked copy reaches lent objects: keep it numbered as
    /// Document.suspended_copy (with this key) instead of undoing it.
    suspend_as: ?SuspendKey = null,

    const inheritable = [_][]const u8{ "Resources", "MediaBox", "CropBox", "Rotate" };

    /// The donor object as its JS context reads it (PDFContext #read): the
    /// stored object, or for pages and other managed structures the graph
    /// as it would be saved.
    fn read(self: *ContextCopier, wanted: parser.Ref) !?parser.Object {
        return if (try self.readOwned(wanted)) |found| found.value else null;
    }

    const Read = struct { value: parser.Object, source: bool, summary: parser.objects.Summary = .unknown };

    /// `read`, and whether the value is the donor file's own (parsed from
    /// it, not replaced since): such values live as long as the file, which
    /// this document keeps alive, so the copy can share their bytes.
    fn readOwned(self: *ContextCopier, wanted: parser.Ref) !?Read {
        const donor = self.donor;
        if (donor.contextEntry(wanted.id)) |entry| {
            // The parser notes whether a value holds page-tree dictionaries:
            // most values need no walk to know.
            const structured = !entry.summary.known or entry.summary.structure;
            if (entry.generation == wanted.generation and !donor.managedReference(wanted) and !(structured and hasStructure(entry.value, 0))) {
                return .{ .value = entry.value, .source = self.shared != null and !self.replaced(wanted.id), .summary = entry.summary };
            }
        }
        const view = try donor.graphView();
        const entry = (try view.graph.get(wanted.id)) orelse return null;
        if (entry.generation != wanted.generation) return null;
        const base = view.graph.base != null and view.graph.base == self.shared and !view.graph.entries.contains(wanted.id);
        return .{ .value = entry.value, .source = base };
    }

    /// Whether an import batch replaced or removed the donor file's object.
    fn replaced(self: *ContextCopier, id: u32) bool {
        for (self.donor.imports.items) |batch| if (batch.graph.entries.contains(id) or batch.removed.contains(id)) return true;
        return false;
    }

    fn hasStructure(value: parser.Object, depth: usize) bool {
        if (depth >= 128) return true;
        return switch (value) {
            .array => |values| for (values) |item| {
                if (hasStructure(item, depth + 1)) break true;
            } else false,
            .dictionary => |values| Document.structureDictionary(value) or for (values) |entry| {
                if (hasStructure(entry.value, depth + 1)) break true;
            } else false,
            .stream => |stream| hasStructure(.{ .dictionary = stream.dictionary }, depth + 1),
            else => false,
        };
    }

    const Pending = struct { target: parser.Ref, value: parser.Object, source: bool, summary: parser.objects.Summary };
    const Frame = struct { references: []const parser.Ref, next: usize = 0 };

    /// Numbers `root` and every object it reaches, depth first with each
    /// object before what it references (the JS copier's order), without
    /// recursing across references; then copies them.
    fn copyRoot(self: *ContextCopier, root: parser.Ref) !?parser.Ref {
        if (self.references.get(root)) |mapped| return mapped;
        var arena = @import("arena.zig").Arena.init(self.target.allocator);
        defer arena.deinit();
        const temporary = arena.allocator();
        var pending: std.ArrayList(Pending) = .empty;
        var stack: std.ArrayList(Frame) = .empty;
        var visited: std.ArrayList(parser.Ref) = .empty;
        const first_number = self.target.context_max_id;
        try self.visit(temporary, root, &pending, &stack, &visited);
        if (!try self.finish(temporary, &pending, &stack, &visited, null)) {
            try self.suspendOrUndo(pending.items, visited.items, 0, first_number, &.{});
            return null;
        }
        return self.references.get(root).?;
    }

    pub const PageCopy = union(enum) { copied: []const parser.Ref, lent, unsupported };

    /// Copies what a page's entries reach as copyPDFPage copies them
    /// (copyRoot's numbering, with the page itself left unnumbered, as the
    /// JS copier returns its copy without registering it); returns the
    /// references in those entries, in `found`, each now with a copy. The caller has checked the page itself
    /// against its JS context; the ancestors it inherits from are checked
    /// like the objects it reaches.
    fn copyPage(self: *ContextCopier, root: parser.Ref, found_allocator: Allocator, found: *std.ArrayList(parser.Ref)) !PageCopy {
        var arena = @import("arena.zig").Arena.init(self.target.allocator);
        defer arena.deinit();
        const temporary = arena.allocator();
        const read_value = (try self.readOwned(root)) orelse return .unsupported;
        if (read_value.value != .dictionary or !isPage(read_value.value)) return .unsupported;
        var ancestors: std.ArrayList(parser.Ref) = .empty;
        self.ancestors = &ancestors;
        const selected = self.pageEntries(temporary, read_value.value.dictionary);
        self.ancestors = null;
        const entries_selected = try selected;
        var pending: std.ArrayList(Pending) = .empty;
        var stack: std.ArrayList(Frame) = .empty;
        var visited: std.ArrayList(parser.Ref) = .empty;
        const first_number = self.target.context_max_id;
        found.clearRetainingCapacity();
        for (entries_selected) |entry| try self.collect(found_allocator, entry.value, found, 1);
        if (found.items.len != 0) try stack.append(temporary, .{ .references = found.items });
        for (ancestors.items) |ancestor| try visited.append(temporary, ancestor);
        const skip = visited.items.len;
        if (!try self.finish(temporary, &pending, &stack, &visited, .{ .root = root, .unnumbered = skip })) {
            try self.suspendOrUndo(pending.items, visited.items, skip, first_number, found.items);
            return .lent;
        }
        return .{ .copied = found.items };
    }

    const Exempt = struct { root: parser.Ref, unnumbered: usize };

    /// Numbers what the stack reaches, then (unless the copy reaches lent
    /// objects and is unchecked: then false is returned, and the caller
    /// suspends or undoes it) copies every pending object. `exempt`: the
    /// first `unnumbered` visited entries were only read, and `root` was
    /// checked already.
    fn finish(self: *ContextCopier, temporary: Allocator, pending: *std.ArrayList(Pending), stack: *std.ArrayList(Frame), visited: *std.ArrayList(parser.Ref), exempt: ?Exempt) !bool {
        while (stack.items.len != 0) {
            const top = &stack.items[stack.items.len - 1];
            if (top.next == top.references.len) {
                _ = stack.pop();
                continue;
            }
            const next = top.references[top.next];
            top.next += 1;
            try self.visit(temporary, next, pending, stack, visited);
        }
        if (!self.checked) {
            const lent = &self.target.context_copy_lent;
            lent.clearRetainingCapacity();
            for (visited.items) |source| {
                if (exempt) |rule| if (source.id == rule.root.id and source.generation == rule.root.generation) continue;
                if (self.donor.lent_ids.contains(source.id)) try lent.appendSlice(self.target.allocator, &.{ source.id, source.generation });
            }
            if (lent.items.len != 0) return false;
        }
        try self.copyPending(pending.items);
        return true;
    }

    /// Copies numbered objects into the batch.
    fn copyPending(self: *ContextCopier, pending: []const Pending) !void {
        const owned = self.batch.arena.allocator();
        try self.batch.graph.entries.ensureUnusedCapacity(owned, @intCast(pending.len));
        defer self.pages_possible = true;
        for (pending) |item| {
            self.from_source = item.source;
            // The donor file's values the parser found plain are shared as
            // they are: copy would share all they hold (stream data, names,
            // plain containers), walking them.
            self.pages_possible = !item.summary.known or item.summary.structure;
            const copied = if (item.source and item.summary.plain()) item.value else try self.copy(item.value, 0);
            self.batch.graph.entries.putAssumeCapacity(item.target.id, .{ .generation = item.target.generation, .value = copied });
            self.batch.graph.max_id = @max(self.batch.graph.max_id, item.target.id);
        }
    }

    /// A copy that reached lent objects copies nothing yet: kept numbered
    /// for a checked retry to resume when it may, else undone (its numbers
    /// and map entries removed). `visited[0..unnumbered]` were only read.
    fn suspendOrUndo(self: *ContextCopier, pending: []const Pending, visited: []const parser.Ref, unnumbered: usize, first_number: u32, found: []const parser.Ref) !void {
        const target = self.target;
        if (self.suspend_as) |key| keep: {
            const allocator = target.allocator;
            var kept: SuspendedCopy = .{ .key = key, .first_number = first_number, .numbered_to = target.context_max_id };
            errdefer kept.deinit(allocator);
            kept.pending = std.ArrayList(Pending).initCapacity(allocator, pending.len) catch break :keep;
            kept.pending.appendSliceAssumeCapacity(pending);
            kept.visited = std.ArrayList(parser.Ref).initCapacity(allocator, visited.len - unnumbered) catch break :keep;
            kept.visited.appendSliceAssumeCapacity(visited[unnumbered..]);
            kept.found = std.ArrayList(parser.Ref).initCapacity(allocator, found.len) catch break :keep;
            kept.found.appendSliceAssumeCapacity(found);
            target.suspended_copy = kept;
            return;
        }
        for (visited[unnumbered..]) |source| _ = self.references.remove(source);
        target.context_max_id = first_number;
    }

    /// Numbers `source` unless it has a number already (one map lookup for
    /// both), then notes what it references.
    fn visit(self: *ContextCopier, temporary: Allocator, source: parser.Ref, pending: *std.ArrayList(Pending), stack: *std.ArrayList(Frame), visited: *std.ArrayList(parser.Ref)) !void {
        const slot = try self.references.getOrPut(self.target.allocator, source);
        if (slot.found_existing) return;
        const target = self.target.nextContextReference() catch |err| {
            _ = self.references.remove(source);
            return err;
        };
        slot.value_ptr.* = target;
        try visited.append(temporary, source);
        const read_value = (try self.readOwned(source)) orelse return;
        const value = read_value.value;
        try pending.append(temporary, .{ .target = target, .value = value, .source = read_value.source, .summary = read_value.summary });
        const summary = read_value.summary;
        if (summary.known and !summary.references) return;
        var found: std.ArrayList(parser.Ref) = .empty;
        self.pages_possible = !summary.known or summary.structure;
        defer self.pages_possible = true;
        try self.collect(temporary, value, &found, 0);
        if (found.items.len != 0) try stack.append(temporary, .{ .references = found.items });
    }

    /// The references in `value`, in the order the copy meets them.
    fn collect(self: *ContextCopier, temporary: Allocator, value: parser.Object, found: *std.ArrayList(parser.Ref), depth: usize) anyerror!void {
        if (depth >= 128) return error.CopyGraphTooDeep;
        switch (value) {
            .reference => |target| try pushRef(temporary, found, target),
            .array => |values| for (values) |item| try self.collectItem(temporary, item, found, depth + 1),
            .dictionary => |values| {
                const selected = if (self.pages_possible and isPage(value)) try self.pageEntries(temporary, values) else values;
                for (selected) |entry| try self.collectItem(temporary, entry.value, found, depth + 1);
            },
            .stream => |stream| for (stream.dictionary) |entry| try self.collectItem(temporary, entry.value, found, depth + 1),
            else => {},
        }
    }

    /// found.append, the common case (room left) inline: small builds call
    /// ArrayList.append for each reference.
    inline fn pushRef(temporary: Allocator, found: *std.ArrayList(parser.Ref), reference: parser.Ref) !void {
        if (found.items.len < found.capacity) {
            found.items.len += 1;
            found.items[found.items.len - 1] = reference;
        } else try found.append(temporary, reference);
    }

    /// collect for an item of a container: references and scalars (most
    /// items) without the call.
    inline fn collectItem(self: *ContextCopier, temporary: Allocator, item: parser.Object, found: *std.ArrayList(parser.Ref), depth: usize) !void {
        if (depth >= 128) return error.CopyGraphTooDeep;
        switch (item) {
            .reference => |target| try pushRef(temporary, found, target),
            .array, .dictionary, .stream => try self.collect(temporary, item, found, depth),
            else => {},
        }
    }

    fn bytes(self: *ContextCopier, data: []const u8) ![]const u8 {
        if (self.shared) |source| {
            const start = @intFromPtr(source.data.ptr);
            const at = @intFromPtr(data.ptr);
            if (data.len != 0 and at >= start and at + data.len <= start + source.data.len) return data;
        }
        return self.batch.arena.dupe(u8, data);
    }

    fn copy(self: *ContextCopier, value: parser.Object, depth: usize) anyerror!parser.Object {
        if (depth >= 128) return error.CopyGraphTooDeep;
        const owned = &self.batch.arena;
        return switch (value) {
            .reference => |target| .{ .reference = self.references.get(target) orelse return error.MissingPdfObject },
            .name => |name| .{ .name = if (self.from_source) name else try owned.dupe(u8, name) },
            .string => |data| .{ .string = try self.string(data) },
            .array => |values| blk: {
                if (self.from_source and @import("copier.zig").plainValue(value, depth)) break :blk value;
                const output = try owned.allocSlice(parser.Object, values.len);
                for (values, output) |item, *target| target.* = try self.copy(item, depth + 1);
                break :blk .{ .array = output };
            },
            .dictionary => |values| if (self.pages_possible and isPage(value)) try self.page(values, depth) else if (self.from_source and @import("copier.zig").plainValue(value, depth)) value else .{ .dictionary = try self.entries(values, depth) },
            .stream => |stream| .{ .stream = .{ .dictionary = try self.entries(stream.dictionary, depth), .data = if (self.from_source) stream.data else try self.bytes(stream.data) } },
            else => value,
        };
    }

    /// Strings keep the form the JS context gives them: as written when the
    /// donor knows it, hexadecimal otherwise.
    fn string(self: *ContextCopier, data: []const u8) ![]const u8 {
        const owned = self.batch.arena.allocator();
        // Formats are keyed by address: every copy gets its own.
        const duplicate = if (data.len == 0) (try owned.alloc(u8, 1))[0..0] else if (self.from_source) data else try owned.dupe(u8, data);
        const format: parser.objects.StringFormat = if (Document.stringFormat(self.donor, @intFromPtr(data.ptr))) |known|
            .{ .literal = known.literal, .raw = try owned.dupe(u8, known.raw) }
        else
            .{ .literal = false, .raw = try hexText(owned, data) };
        try self.batch.graph.string_formats.own.put(owned, @intFromPtr(duplicate.ptr), format);
        return duplicate;
    }

    fn hexText(allocator: Allocator, data: []const u8) ![]u8 {
        const digits = "0123456789ABCDEF";
        const output = try allocator.alloc(u8, data.len * 2);
        for (data, 0..) |byte, index| {
            output[index * 2] = digits[byte >> 4];
            output[index * 2 + 1] = digits[byte & 15];
        }
        return output;
    }

    fn entries(self: *ContextCopier, values: []const parser.objects.Entry, depth: usize) ![]parser.objects.Entry {
        const owned = &self.batch.arena;
        const output = try owned.allocSlice(parser.objects.Entry, values.len);
        if (depth + 1 >= 128 and values.len != 0) return error.CopyGraphTooDeep;
        for (values, output) |entry, *target| target.* = .{ .key = if (self.from_source) entry.key else try owned.dupe(u8, entry.key), .value = switch (entry.value) {
            // Most entries: copied without the call.
            .integer, .real, .boolean, .null => entry.value,
            .reference => |reference| .{ .reference = self.references.get(reference) orelse return error.MissingPdfObject },
            else => try self.copy(entry.value, depth + 1),
        } };
        return output;
    }

    fn isPage(value: parser.Object) bool {
        const kind = value.get("Type") orelse return false;
        return kind == .name and parser.objects.isName(kind.name, "Page");
    }

    /// Inherited entries can come from objects that are not the donor
    /// file's own: a page's copy shares nothing.
    fn page(self: *ContextCopier, values: []const parser.objects.Entry, depth: usize) !parser.Object {
        const outer = self.from_source;
        self.from_source = false;
        defer self.from_source = outer;
        return .{ .dictionary = try self.entries(try self.pageEntries(self.batch.arena.allocator(), values), depth) };
    }

    /// A page's entries as PDFObjectCopier.copyPDFPage copies them: those
    /// it inherits and lacks appended (the nearest ancestor's), /Parent
    /// left out.
    fn pageEntries(self: *ContextCopier, allocator: Allocator, values: []const parser.objects.Entry) ![]const parser.objects.Entry {
        var selected: std.ArrayList(parser.objects.Entry) = .empty;
        for (values) |entry| if (!parser.objects.isName(entry.key, "Parent")) try selected.append(allocator, entry);
        const own: parser.Object = .{ .dictionary = @constCast(values) };
        for (inheritable) |key| {
            if (own.get(key) != null) continue;
            var node = own;
            var steps: usize = 0;
            const found: ?parser.Object = while (steps < 64) : (steps += 1) {
                const parent = node.get("Parent") orelse break null;
                node = switch (parent) {
                    .reference => |target| read: {
                        if (self.ancestors) |list| try list.append(allocator, target);
                        break :read (try self.read(target)) orelse break null;
                    },
                    else => parent,
                };
                if (node != .dictionary) break null;
                if (node.get(key)) |value| break value;
            } else null;
            if (found) |value| try selected.append(allocator, .{ .key = key, .value = value });
        }
        return selected.items;
    }
};

const SnapshotCache = struct {
    arena: @import("arena.zig").Arena,
    graph: parser.Snapshot,
    applied: usize = 0,
    last: ?*ImportBatch = null,
};

pub const Document = struct {
    allocator: Allocator,
    pages: std.ArrayList(*Page) = .empty,
    registry: std.ArrayList(*Page) = .empty,
    imports: std.ArrayList(*ImportBatch) = .empty,
    next_id: u32 = 0,
    source: ?*parser.Source = null,
    annotation_transforms: std.ArrayList(AnnotationTransform) = .empty,
    images: std.ArrayList(*image_codec.Image) = .empty,
    custom: std.ArrayList(*custom_fonts.Font) = .empty,
    aliases: std.ArrayList(FontAlias) = .empty,
    standard_references: [fonts.len]?parser.Ref = @splat(null),
    context_max_id: u32 = 0,
    embedded: std.ArrayList(embedded_pages.Embedded) = .empty,
    snapshot_cache: ?*SnapshotCache = null,
    /// The largest object number of the first `count` import batches (see
    /// contextObjectLimit).
    imports_limit: struct { count: usize = 0, max_id: u32 = 0 } = .{},
    /// See settledWrites.
    batch_writes: struct { count: usize = 0, map: std.AutoHashMapUnmanaged(u32, u32) = .empty } = .{},
    /// A base graph was asked for before: the next request builds the memo.
    snapshot_wanted: bool = false,
    copy_source: ?*CopySource = null,
    /// The copy token pristineForCopy last answered true for (0: none).
    pristine_token: u64 = 0,
    /// Sources of other documents whose stream data copied pages share.
    shared_sources: std.ArrayList(*parser.Source) = .empty,
    graph_view: ?*GraphView = null,
    /// Reference maps of the low-level PDFObjectCopier sessions copying
    /// into this document, by session (see copyContextObject).
    context_copies: parser.IdMap(ContextCopy) = .empty,
    /// Object numbers the JS context has read or written: it may hold edits
    /// to them the engine has not seen (see copyContextObject).
    lent_ids: parser.IdMap(void) = .empty,
    /// The lent objects the last unchecked copyContextObject reached.
    context_copy_lent: std.ArrayList(u32) = .empty,
    /// The last copy that stopped at lent objects, kept numbered for a
    /// checked retry of it (see SuspendedCopy); undone by any other copy.
    suspended_copy: ?SuspendedCopy = null,
    /// How many graph views were dropped: values read from one are valid
    /// while this is unchanged.
    graph_views_dropped: u64 = 0,
    /// Set by callers for the length of one call: the JS side's version of
    /// this document (0: unknown). managedReference then answers from an
    /// index built once per version instead of scanning every page.
    managed_token: u64 = 0,
    managed_index_token: u64 = 0,
    managed_index: parser.objects.RefMap(void) = .empty,
    // While a graph view is built, objects synthesized for it (page tree,
    // content streams, unreserved fonts) are numbered from here, away from
    // the numbers the JS context allocates.
    synthetic_base: u32 = 0,
    /// Entries of the page tree's root set from JS; Type, Count, Kids and
    /// Parent are the engine's.
    tree_entries: []parser.objects.Entry = &.{},
    /// The page tree's number, once something other than the catalog
    /// refers to it (otherwise it is numbered when saved).
    tree_reference: ?parser.Ref = null,
    /// Managed objects (fonts, images, embedded pages) edited from JS: their
    /// stored object is written instead of the generated one. The value is
    /// 0, or for a custom font its revision + 1: the font's next change
    /// (more glyphs) generates it again, as pdf-lib embeds it again.
    frozen: parser.objects.RefMap(u32) = .empty,
    /// Where pages' content bytes live, freed with the document. Pages are
    /// mostly drawn one after another, so the growing list is the arena's
    /// last allocation and grows in place; the arena's chunks come from
    /// `allocator` in blocks large enough for the warm pool (warm_pool.zig)
    /// to hand out pages already faulted in, instead of the many small
    /// buffers whose fresh pages each cost a fault on the caller's thread.
    content_arena: @import("arena.zig").Arena,

    pub fn init(allocator: Allocator) Document {
        return .{ .allocator = allocator, .content_arena = .init(allocator) };
    }

    fn contentAllocator(self: *Document) Allocator {
        return self.content_arena.allocator();
    }

    pub fn deinit(self: *Document) void {
        defer self.content_arena.deinit();
        for (self.registry.items) |page| {
            page.contents.deinit(self.contentAllocator());
            page.states.deinit(self.allocator);
            page.boundaries.deinit(self.allocator);
            page.transforms.deinit(self.allocator);
            page.image_ids.deinit(self.allocator);
            page.embedded_ids.deinit(self.allocator);
            page.selected_fonts.deinit(self.allocator);
            destroyPage(self.allocator, page);
        }
        self.registry.deinit(self.allocator);
        self.pages.deinit(self.allocator);
        for (self.imports.items) |batch| {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        self.imports.deinit(self.allocator);
        self.batch_writes.map.deinit(self.allocator);
        self.annotation_transforms.deinit(self.allocator);
        for (self.images.items) |image| image.deinit(self.allocator);
        self.images.deinit(self.allocator);
        for (self.custom.items) |font| font.deinit(self.allocator);
        self.custom.deinit(self.allocator);
        for (self.aliases.items) |alias| self.allocator.free(alias.name);
        self.aliases.deinit(self.allocator);
        self.embedded.deinit(self.allocator);
        self.dropSnapshotCache();
        self.dropCopySource();
        self.dropGraphView();
        var copies = self.context_copies.valueIterator();
        while (copies.next()) |copy| copy.references.deinit(self.allocator);
        self.context_copies.deinit(self.allocator);
        self.lent_ids.deinit(self.allocator);
        self.frozen.deinit(self.allocator);
        self.context_copy_lent.deinit(self.allocator);
        if (self.suspended_copy) |*kept| kept.deinit(self.allocator);
        self.managed_index.deinit(self.allocator);
        if (self.source) |source| source.deinit(self.allocator);
        for (self.shared_sources.items) |source| source.deinit(self.allocator);
        self.shared_sources.deinit(self.allocator);
    }

    fn dropSnapshotCache(self: *Document) void {
        if (self.snapshot_cache) |cache| {
            cache.arena.deinit();
            self.allocator.destroy(cache);
            self.snapshot_cache = null;
        }
    }

    fn dropCopySource(self: *Document) void {
        if (self.copy_source) |cache| {
            cache.document.deinit();
            cache.arena.deinit();
            self.allocator.destroy(cache);
            self.copy_source = null;
        }
    }

    /// Whether the document is exactly as loaded, so pages can be copied
    /// from its parsed source directly instead of from a saved and parsed
    /// copy: nothing imported, embedded, drawn or reordered, and each page's
    /// size, rotation and boxes still those of its dictionary.
    fn pristineForCopy(self: *const Document) bool {
        const source = self.source orelse return false;
        if (source.trailer.get("Encrypt") != null) return false;
        if (!(self.importsLeavePageTree(source) catch false)) return false;
        if (self.images.items.len != 0 or self.custom.items.len != 0 or self.aliases.items.len != 0 or self.embedded.items.len != 0) return false;
        if (self.annotation_transforms.items.len != 0 or self.graph_view != null) return false;
        for (self.standard_references) |reference| if (reference != null) return false;
        if (self.pages.items.len != self.registry.items.len) return false;
        for (self.pages.items, self.registry.items) |page, registered| {
            if (page != registered) return false;
            if (page.original == null or page.reference == null or page.form_annots != null or page.form_xobjects != null) return false;
            if (page.contents.items.len != 0 or page.states.items.len != 0 or page.boundaries.items.len != 0 or page.transforms.items.len != 0) return false;
            if (page.image_ids.items.len != 0 or page.embedded_ids.items.len != 0 or page.selected_fonts.items.len != 0) return false;
            if (!(pageMatchesDictionary(source, page) catch false)) return false;
        }
        return true;
    }

    /// Whether no import batch (objects the JS side changed, such as the
    /// document information) replaces or removes a page tree node or the
    /// catalog's page tree, so copied pages read the batches only for the
    /// objects they reach. A few batches only: many go the general way.
    fn importsLeavePageTree(self: *const Document, source: *parser.Source) !bool {
        var budget: usize = 256;
        const root = source.trailer.get("Root");
        for (self.imports.items) |batch| {
            if (batch.graph.entries.count() + batch.removed.count() > budget) return false;
            budget -= batch.graph.entries.count() + batch.removed.count();
            var removed = batch.removed.keyIterator();
            while (removed.next()) |id| if (try sourcePageNode(source, id.*) or (root != null and root.? == .reference and root.?.reference.id == id.*)) return false;
            var entries = batch.graph.entries.iterator();
            while (entries.next()) |entry| {
                const id = entry.key_ptr.*;
                if (isPageNode(entry.value_ptr.value) or try sourcePageNode(source, id)) return false;
                if (root != null and root.? == .reference and root.?.reference.id == id) {
                    const catalog = try source.dereference(root.?);
                    const before = catalog.get("Pages") orelse return false;
                    const after = entry.value_ptr.value.get("Pages") orelse return false;
                    if (before != .reference or after != .reference or before.reference.id != after.reference.id) return false;
                }
            }
        }
        return true;
    }

    fn isPageNode(value: parser.Object) bool {
        const kind = value.get("Type") orelse return false;
        return kind == .name and (parser.objects.isName(kind.name, "Page") or parser.objects.isName(kind.name, "Pages"));
    }

    fn sourcePageNode(source: *parser.Source, id: u32) !bool {
        const entry = source.entries.get(id) orelse return false;
        if (!entry.active) return false;
        return isPageNode(try source.resolve(.{ .id = id, .generation = entry.generation }, 0));
    }

    /// Whether size, origin, rotation and boxes are what loading the page's
    /// dictionary gives.
    fn pageMatchesDictionary(source: *parser.Source, page: *const Page) !bool {
        const node = page.original.?;
        const media = try source.dereference(node.get("MediaBox") orelse return false);
        if (media != .array or media.array.len != 4) return false;
        var coordinates: [4]f64 = undefined;
        for (media.array, &coordinates) |coordinate, *value| value.* = try (try source.dereference(coordinate)).number();
        if (page.size.width != coordinates[2] - coordinates[0] or page.size.height != coordinates[3] - coordinates[1]) return false;
        if (page.origin[0] != coordinates[0] or page.origin[1] != coordinates[1]) return false;
        var rotation: i32 = 0;
        if (node.get("Rotate")) |raw| rotation = @intFromFloat(try (try source.dereference(raw)).number());
        if (page.rotation != rotation) return false;
        for (box_keys, page.boxes) |key, box| {
            const raw = node.get(key) orelse {
                if (box != null) return false;
                continue;
            };
            const rectangle = try source.dereference(raw);
            if (rectangle == .null) {
                if (box != null) return false;
                continue;
            }
            const expected = box orelse return false;
            if (rectangle != .array or rectangle.array.len != 4) return false;
            var values: [4]f64 = undefined;
            for (rectangle.array, &values) |coordinate, *value| value.* = try (try source.dereference(coordinate)).number();
            if (expected.x != values[0] or expected.y != values[1] or expected.width != values[2] - values[0] or expected.height != values[3] - values[1]) return false;
        }
        return true;
    }

    /// The document saved and parsed again, memoized under `token` (the
    /// caller's mutation version: equal tokens promise an unchanged document).
    fn copySource(self: *Document, token: u64) !*Document {
        if (self.copy_source) |cache| {
            if (cache.token == token) return &cache.document;
            self.dropCopySource();
        }
        const cache = try self.allocator.create(CopySource);
        cache.* = .{ .arena = .init(self.allocator), .document = undefined, .token = token };
        errdefer {
            cache.arena.deinit();
            self.allocator.destroy(cache);
        }
        const owned = cache.arena.allocator();
        const bytes = try self.save(owned);
        cache.document = try Document.load(owned, bytes);
        self.copy_source = cache;
        return &cache.document;
    }

    /// Merges import batches, in order, into `graph`.
    fn applyImportBatches(graph: *parser.Snapshot, allocator: Allocator, batches: []const *ImportBatch) !void {
        var incoming: usize = 0;
        for (batches) |batch| incoming += batch.graph.entries.count();
        try graph.entries.ensureUnusedCapacity(allocator, @intCast(@min(incoming, std.math.maxInt(u32))));
        for (batches) |batch| {
            var iterator = batch.graph.entries.iterator();
            while (iterator.next()) |entry| try graph.entries.put(allocator, entry.key_ptr.*, entry.value_ptr.*);
            var removed = batch.removed.keyIterator();
            while (removed.next()) |id| try graph.remove(id.*);
            graph.max_id = @max(graph.max_id, batch.graph.max_id);
            if (batch.graph.trailer.get("Root")) |root| graph.trailer = try parser.put(allocator, graph.trailer, "Root", root);
            if (batch.graph.trailer.get("Info")) |info| graph.trailer = try parser.put(allocator, graph.trailer, "Info", info);
        }
    }

    fn refreshSnapshotCache(self: *Document) !*SnapshotCache {
        if (self.snapshot_cache) |cache| {
            const valid = cache.applied <= self.imports.items.len and (cache.applied == 0 or self.imports.items[cache.applied - 1] == cache.last.?);
            if (!valid) self.dropSnapshotCache();
        }
        if (self.snapshot_cache == null) {
            const created = try self.allocator.create(SnapshotCache);
            created.* = .{ .arena = .init(self.allocator), .graph = undefined };
            errdefer {
                created.arena.deinit();
                self.allocator.destroy(created);
            }
            const owned = created.arena.allocator();
            created.graph = if (self.source) |source| try source.snapshot(owned) else parser.Snapshot{ .allocator = owned, .trailer = .{ .dictionary = &.{} } };
            self.snapshot_cache = created;
        }
        const cache = self.snapshot_cache.?;
        errdefer self.dropSnapshotCache();
        const pending = self.imports.items[cache.applied..];
        // Merged: a layer no longer reads through to the graph it was made over.
        for (pending) |batch| batch.graph.under = null;
        try applyImportBatches(&cache.graph, cache.arena.allocator(), pending);
        cache.applied += pending.len;
        if (pending.len != 0) cache.last = pending[pending.len - 1];
        return cache;
    }

    pub fn load(allocator: Allocator, input: []const u8) !Document {
        return loadWithOptions(allocator, input, .{});
    }

    pub fn loadWithOptions(allocator: Allocator, input: []const u8, options: parser.Source.LoadOptions) !Document {
        var document = Document.init(allocator);
        errdefer document.deinit();
        const source = try parser.Source.loadWithOptions(allocator, input, options);
        document.source = source;
        document.loadPageTree() catch |failure| {
            // With ignoreEncryption, encrypted objects (object streams in
            // particular) cannot be decoded; like pdf-lib, the document still
            // loads, without the pages it cannot read.
            if (!options.ignore_encryption or source.trailer.get("Encrypt") == null) return failure;
            document.dropPages();
        };
        return document;
    }

    const default_media_box = [4]f64{ 0, 0, 612, 792 };

    fn mediaBoxOf(source: *parser.Source, raw: ?parser.Object) ![4]f64 {
        const box = try source.dereference(raw orelse return error.MissingMediaBox);
        if (box != .array or box.array.len != 4) return error.InvalidMediaBox;
        var coordinates: [4]f64 = undefined;
        for (box.array, &coordinates) |coordinate, *destination| {
            destination.* = try (try source.dereference(coordinate)).number();
            if (!std.math.isFinite(destination.*)) return error.InvalidMediaBox;
        }
        return coordinates;
    }

    fn loadPageTree(self: *Document) !void {
        const source = self.source.?;
        const catalog = try source.dereference(source.trailer.get("Root") orelse return error.MissingCatalog);
        const root = catalog.get("Pages") orelse return error.MissingPageTree;
        var seen: parser.IdMap(void) = .empty;
        var loaded: parser.objects.RefMap(*Page) = .empty;
        try self.loadPages(root, @splat(null), &seen, &loaded, 0);
        // The page tree keeps its number, as in pdf-lib: references to it
        // stay live (its inheritable entries were read into the pages).
        if (root == .reference and loaded.get(root.reference) == null) {
            const tree = source.dereference(root) catch null;
            if (tree) |node| if (node == .dictionary) {
                if (node.get("Type")) |kind| if (kind == .name and std.mem.eql(u8, kind.name, "Pages")) {
                    self.tree_reference = root.reference;
                };
            };
        }
    }

    fn dropPages(self: *Document) void {
        for (self.registry.items) |page| {
            page.contents.deinit(self.contentAllocator());
            page.states.deinit(self.allocator);
            page.boundaries.deinit(self.allocator);
            page.transforms.deinit(self.allocator);
            page.image_ids.deinit(self.allocator);
            page.embedded_ids.deinit(self.allocator);
            page.selected_fonts.deinit(self.allocator);
            destroyPage(self.allocator, page);
        }
        self.registry.clearRetainingCapacity();
        self.pages.clearRetainingCapacity();
    }

    fn loadPages(self: *Document, raw: parser.Object, inherited: [4]?parser.Object, seen: *parser.IdMap(void), loaded: *parser.objects.RefMap(*Page), depth: usize) anyerror!void {
        if (depth >= 128) return error.PageTreeTooDeep;
        const source = self.source.?;
        const allocator = source.arena.allocator();
        if (raw == .reference) {
            if (seen.contains(raw.reference.id)) return error.CyclicPageTree;
            try seen.put(allocator, raw.reference.id, {});
        }
        defer if (raw == .reference) {
            _ = seen.remove(raw.reference.id);
        };
        // Page tree nodes keep their text (copied pages are written from it).
        const recording = source.record_templates;
        source.record_templates = true;
        var node = source.dereference(raw) catch |failure| {
            source.record_templates = recording;
            return failure;
        };
        source.record_templates = recording;
        if (node != .dictionary) return error.InvalidPageTree;
        var attributes = inherited;
        const keys = [_][]const u8{ "MediaBox", "Resources", "Rotate", "CropBox" };
        for (keys, 0..) |key, index| if (node.get(key)) |attribute| {
            attributes[index] = attribute;
        };
        const kind = try source.dereference(node.get("Type") orelse return error.InvalidPageTree);
        if (kind != .name) return error.InvalidPageTree;
        if (std.mem.eql(u8, kind.name, "Pages")) {
            const kids = try source.dereference(node.get("Kids") orelse return error.InvalidPageTree);
            if (kids != .array) return error.InvalidPageTree;
            for (kids.array) |child| self.loadPages(child, attributes, seen, loaded, depth + 1) catch |failure| switch (failure) {
                // A kid that cannot be read is left out, as pdf-lib does
                // (it parses such objects as PDFInvalidObject and its page
                // tree walk skips them); the rest of the document loads.
                error.OutOfMemory, error.TooManyPages, error.TooManyObjects, error.CyclicPageTree, error.PageTreeTooDeep => return failure,
                else => {},
            };
            return;
        }
        if (!std.mem.eql(u8, kind.name, "Page")) return error.InvalidPageTree;
        if (raw == .reference) if (loaded.get(raw.reference)) |page| {
            try self.pages.append(self.allocator, page);
            return;
        };
        for (keys, attributes) |key, attribute| if (attribute) |value| {
            node = try parser.put(allocator, node, key, value);
        };
        // A missing or unreadable MediaBox reads as US Letter, the default
        // PDF viewers use; the page's dictionary is kept as it was.
        const coordinates = mediaBoxOf(source, attributes[0]) catch |failure| switch (failure) {
            error.OutOfMemory => return failure,
            else => default_media_box,
        };
        const id = try self.insertPage(@intCast(self.pages.items.len), coordinates[2] - coordinates[0], coordinates[3] - coordinates[1]);
        const page = try self.findPage(id);
        page.original = node;
        page.reference = if (raw == .reference) raw.reference else null;
        if (raw == .reference) try loaded.put(allocator, raw.reference, page);
        page.origin = .{ coordinates[0], coordinates[1] };
        for (box_keys, 0..) |key, index| {
            if (node.get(key)) |raw_box| {
                // An unreadable CropBox, BleedBox, TrimBox or ArtBox is
                // ignored (the page then uses its MediaBox for it).
                const values = mediaBoxOf(source, raw_box) catch |failure| switch (failure) {
                    error.OutOfMemory => return failure,
                    else => continue,
                };
                const parsed_box = Box{ .x = values[0], .y = values[1], .width = values[2] - values[0], .height = values[3] - values[1] };
                validBox(parsed_box) catch continue;
                page.boxes[index] = parsed_box;
            }
        }
        if (attributes[2]) |rotation| rotate: {
            // An unreadable /Rotate, or one that is not a multiple of 90, is
            // ignored as viewers do.
            const value = source.dereference(rotation) catch |failure| switch (failure) {
                error.OutOfMemory => return failure,
                else => break :rotate,
            };
            const angle = value.number() catch break :rotate;
            if (!std.math.isFinite(angle) or angle < std.math.minInt(i32) or angle > std.math.maxInt(i32) or @mod(angle, 90) != 0) break :rotate;
            page.rotation = @intFromFloat(angle);
            page.own_rotation = true;
        }
        // Resource-name prefixes need the page's resources: computed on first
        // access through findPage, so loading does not parse them.
        page.prefixes_pending = true;
    }

    /// Picks font/graphics-state/image resource-name prefixes that do not
    /// collide with a page's existing resources (a loaded page's, or one
    /// whose dictionary was set from JS).
    fn computePrefixes(self: *Document, page: *Page) !void {
        if (!page.prefixes_pending) return;
        const node = page.original orelse parser.Object{ .dictionary = &.{} };
        const resources = self.contextValue(node.get("Resources") orelse .null);
        const font_dictionary = self.contextValue(resources.get("Font") orelse .null);
        var level: usize = 0;
        while (hasIndexedKey(font_dictionary, try underscored("BMF", level), fonts.len + self.custom.items.len)) level += 1;
        page.font_prefix = try underscored("BMF", level);
        page.state_prefix = try unusedPrefix("GS", self.contextValue(resources.get("ExtGState") orelse .null));
        page.image_prefix = try unusedPrefix("Im", self.contextValue(resources.get("XObject") orelse .null));
        page.prefixes_pending = false;
    }

    /// `base` after `level` underscores (prefixes are chosen from these, so
    /// they need no allocation).
    fn underscored(comptime base: []const u8, level: usize) ![]const u8 {
        const all = "________________________________________________________________" ++ base;
        if (level > 64) return error.TooManyResourceNames;
        return all[64 - level ..];
    }

    /// The first of `base`, `_base`, ... that no key of `dictionary` starts with.
    fn unusedPrefix(comptime base: []const u8, dictionary: parser.Object) ![]const u8 {
        var level: usize = 0;
        while (true) : (level += 1) {
            const prefix = try underscored(base, level);
            if (dictionary != .dictionary) return prefix;
            const collision = for (dictionary.dictionary) |entry| {
                if (std.mem.startsWith(u8, entry.key, prefix)) break true;
            } else false;
            if (!collision) return prefix;
        }
    }

    /// `value`, a reference followed through the document's objects (null
    /// when it names none).
    fn contextValue(self: *const Document, value: parser.Object) parser.Object {
        if (value != .reference) return value;
        const entry = self.contextEntry(value.reference.id) orelse return .null;
        return if (entry.generation == value.reference.generation) entry.value else .null;
    }

    /// Whether `dictionary` has a key `prefix` followed by an index below
    /// `count`, as `{s}{d}` writes it (the names of fonts added to a page).
    fn hasIndexedKey(dictionary: parser.Object, prefix: []const u8, count: usize) bool {
        const entries = switch (dictionary) {
            .dictionary => |entries| entries,
            .stream => |stream| stream.dictionary,
            else => return false,
        };
        for (entries) |entry| {
            if (!std.mem.startsWith(u8, entry.key, prefix)) continue;
            const digits = entry.key[prefix.len..];
            if (digits.len == 0 or digits.len > 10 or (digits.len > 1 and digits[0] == '0')) continue;
            var index: u64 = 0;
            for (digits) |digit| {
                if (digit < '0' or digit > '9') break;
                index = index * 10 + (digit - '0');
            } else if (index < count or (index >= alias_start and index <= std.math.maxInt(u32))) return true;
        }
        return false;
    }

    test hasIndexedKey {
        const entries = [_]parser.objects.Entry{
            .{ .key = "BMF", .value = .null },  .{ .key = "BMF01", .value = .null }, .{ .key = "BMF14", .value = .null },
            .{ .key = "BMFx", .value = .null }, .{ .key = "F3", .value = .null },
        };
        const dictionary = parser.Object{ .dictionary = @constCast(&entries) };
        try std.testing.expect(!hasIndexedKey(dictionary, "BMF", 14));
        try std.testing.expect(hasIndexedKey(dictionary, "BMF", 15));
        try std.testing.expect(hasIndexedKey(dictionary, "F", 4));
        try std.testing.expect(!hasIndexedKey(dictionary, "F", 3));
        try std.testing.expect(!hasIndexedKey(.null, "F", 3));
        // Font aliases (a standard font embedded again) are numbered from alias_start.
        const aliased = [_]parser.objects.Entry{.{ .key = "BMF2147483648", .value = .null }};
        try std.testing.expect(hasIndexedKey(.{ .dictionary = @constCast(&aliased) }, "BMF", 14));
    }

    /// A page's memory, for the caller to fill with `page.* = .{...}`.
    /// Pages are large, and safe builds would fill them with 0xAA on
    /// allocation and again when freed.
    fn createPage(allocator: Allocator) !*Page {
        const raw = allocator.rawAlloc(@sizeOf(Page), .of(Page), @returnAddress()) orelse return error.OutOfMemory;
        return @ptrCast(@alignCast(raw));
    }

    fn destroyPage(allocator: Allocator, page: *Page) void {
        allocator.rawFree(@as([*]u8, @ptrCast(page))[0..@sizeOf(Page)], .of(Page), @returnAddress());
    }

    pub fn insertPage(self: *Document, index: u32, width: f64, height: f64) !u32 {
        if (index > self.pages.items.len) return error.InvalidPageIndex;
        try validSize(width, height);
        if (self.next_id == std.math.maxInt(u32)) return error.TooManyPages;
        const id = self.next_id;
        const page = try createPage(self.allocator);
        errdefer destroyPage(self.allocator, page);
        try self.registry.ensureUnusedCapacity(self.allocator, 1);
        try self.pages.ensureUnusedCapacity(self.allocator, 1);
        page.* = .{ .id = id, .size = .{ .width = width, .height = height }, .rotation = self.treeRotation() };
        self.registry.appendAssumeCapacity(page);
        self.pages.insertAssumeCapacity(index, page);
        self.next_id += 1;
        return id;
    }

    pub fn removePage(self: *Document, index: u32) !void {
        if (index >= self.pages.items.len) return error.InvalidPageIndex;
        _ = self.pages.orderedRemove(index);
    }

    pub fn insertExistingPage(self: *Document, index: u32, id: u32) !void {
        if (index > self.pages.items.len) return error.InvalidPageIndex;
        const page = try self.findPage(id);
        try self.pages.insert(self.allocator, index, page);
    }

    fn findPage(self: *Document, id: u32) !*Page {
        // Ids are assigned in increasing order and pages are only appended.
        const items = self.registry.items;
        var low: usize = 0;
        var high = items.len;
        while (low < high) {
            const middle = low + (high - low) / 2;
            if (items[middle].id < id) low = middle + 1 else high = middle;
        }
        const page = if (low < items.len and items[low].id == id) items[low] else for (items) |candidate| {
            if (candidate.id == id) break candidate;
        } else return error.InvalidPageHandle;
        if (page.prefixes_pending) try self.computePrefixes(page);
        return page;
    }

    fn reserveReference(self: *Document) !parser.Ref {
        const batch = try self.newImportBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        const reference = (try batch.graph.add(.null)).reference;
        try self.imports.append(self.allocator, batch);
        return reference;
    }

    pub fn pageReference(self: *Document, id: u32) !parser.Ref {
        const page = try self.findPage(id);
        if (page.reference) |reference| return reference;
        const reference = try self.reserveReference();
        page.reference = reference;
        return reference;
    }

    pub fn fontReference(self: *Document, id: u32) !parser.Ref {
        if (id < fonts.len) {
            if (self.standard_references[id]) |reference| return reference;
            const reference = try self.reserveReference();
            self.standard_references[id] = reference;
            return reference;
        }
        if (id >= alias_start) {
            if (id - alias_start >= self.aliases.items.len) return error.InvalidFont;
            return self.aliases.items[id - alias_start].reference;
        }
        return (try self.customFont(id)).reference orelse error.InvalidCustomFont;
    }

    pub fn imageReference(self: *Document, id: u32) !parser.Ref {
        if (id >= self.images.items.len) return error.InvalidImage;
        return self.images.items[id].reference orelse error.InvalidImage;
    }

    pub fn embeddedPageReference(self: *Document, id: u32) !parser.Ref {
        if (id >= self.embedded.items.len) return error.InvalidEmbeddedPage;
        return self.embedded.items[id].reference;
    }

    pub fn copyPages(self: *Document, donor: *const Document, indices: []const u32, result_allocator: Allocator) ![]u32 {
        return self.copyPagesVersioned(donor, indices, 0, result_allocator);
    }

    /// copyPages; a nonzero `token` names the donor's current state, so the
    /// donor's parsed copy is reused while the token stays the same.
    pub fn copyPagesVersioned(self: *Document, donor: *const Document, indices: []const u32, token: u64, result_allocator: Allocator) ![]u32 {
        for (indices) |index| if (index >= donor.pages.items.len) return error.InvalidPageIndex;
        if (indices.len > std.math.maxInt(u32) - self.next_id) return error.TooManyPages;
        const ids = try result_allocator.alloc(u32, indices.len);
        errdefer result_allocator.free(ids);
        if (indices.len == 0) return ids;
        var temporary = @import("arena.zig").Arena.init(self.allocator);
        defer temporary.deinit();
        var local: ?Document = null;
        defer if (local) |*document| document.deinit();
        // The cache lives on the donor, which is otherwise only read here.
        // A token names the donor's state, so a pristine answer holds while
        // the token does.
        const pristine = (token != 0 and donor.pristine_token == token) or donor.pristineForCopy();
        if (pristine and token != 0) @constCast(donor).pristine_token = token;
        const parsed: *Document = if (pristine) @constCast(donor) else if (token != 0) try @constCast(donor).copySource(token) else blk: {
            const bytes = try donor.save(temporary.allocator());
            local = try Document.load(temporary.allocator(), bytes);
            break :blk &local.?;
        };
        const batch = try self.newImportBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        const owned = batch.arena.allocator();
        var copier = Copier{ .source = parsed.source.?, .destination = &batch.graph };
        if (parsed == donor) {
            const layers = try temporary.allocator().alloc(Copier.Layer, donor.imports.items.len);
            for (donor.imports.items, layers) |import, *layer| layer.* = .{ .graph = &import.graph, .removed = &import.removed };
            copier.overlay = layers;
            // The donor's bytes outlive it while this document holds them.
            const source = donor.source.?;
            if (donor != self and sameAllocator(donor.allocator, self.allocator)) {
                if (std.mem.indexOfScalar(*parser.Source, self.shared_sources.items, source) == null) {
                    try self.shared_sources.append(self.allocator, source);
                    source.retain();
                }
                copier.share_source_data = true;
            }
        }
        // Objects first read while copying keep their text, which the copy
        // is then written from (see parser.Source.Template).
        const recording = copier.share_source_data;
        if (recording) copier.source.record_templates = true;
        defer if (recording) {
            copier.source.record_templates = false;
        };
        // Room for what a copy usually reaches (pages, contents, resources),
        // up to the whole source, so the maps rarely grow while copying.
        const expected: u32 = @intCast(@min(@as(u64, copier.source.entries.count()) + indices.len, @as(u64, indices.len) * 16 + 64));
        try copier.references.ensureTotalCapacity(owned, expected);
        try batch.graph.entries.ensureTotalCapacity(owned, expected);
        const targets = try owned.alloc(parser.Object, indices.len);
        for (indices, targets) |index, *target| {
            target.* = try batch.graph.add(.null);
            const reference = parsed.pages.items[index].reference.?;
            if (!copier.references.contains(reference)) try copier.references.put(owned, reference, target.reference);
        }
        var staged: std.ArrayList(*Page) = .empty;
        errdefer for (staged.items) |page| destroyPage(self.allocator, page);
        try staged.ensureTotalCapacity(owned, indices.len);
        for (indices, targets, ids, 0..) |index, target, *id, offset| {
            const original = parsed.pages.items[index];
            try parsed.computePrefixes(original);
            const dictionary = try copier.copy(original.original.?, 0);
            try batch.graph.replace(target.reference, dictionary);
            const prefix = try owned.dupe(u8, original.font_prefix);
            const state_prefix = try owned.dupe(u8, original.state_prefix);
            const image_prefix = try owned.dupe(u8, original.image_prefix);
            const text = try copiedPageText(&copier, original, dictionary, target.reference, owned);
            const page = try createPage(self.allocator);
            page.* = .{
                .copied_text = text,
                .id = self.next_id + @as(u32, @intCast(offset)),
                .size = original.size,
                .rotation = original.rotation,
                // As pdf-lib's copier: an inherited rotation is copied as the page's own.
                .own_rotation = original.own_rotation or original.rotation != 0,
                .origin = original.origin,
                .original = dictionary,
                .reference = target.reference,
                .font_prefix = prefix,
                .state_prefix = state_prefix,
                .boxes = original.boxes,
                .image_prefix = image_prefix,
            };
            id.* = page.id;
            staged.appendAssumeCapacity(page);
        }
        try self.registry.ensureUnusedCapacity(self.allocator, indices.len);
        try self.imports.ensureUnusedCapacity(self.allocator, 1);
        self.registry.appendSliceAssumeCapacity(staged.items);
        self.imports.appendAssumeCapacity(batch);
        self.next_id += @intCast(indices.len);
        return ids;
    }

    /// The CopiedPage for `copy` (the copy of `page`, object `target`):
    /// null unless the source page's text says what the copy holds, that
    /// is, the copy shares the source's bytes, the page has no inherited
    /// attributes (which its dictionary holds but its text does not), and
    /// every reference in the text but /Parent has a copy.
    fn copiedPageText(copier: *Copier, page: *const Page, copy: parser.Object, target: parser.Ref, allocator: Allocator) !?*const CopiedPage {
        if (!copier.share_source_data or copier.formats != null or copy != .dictionary) return null;
        const reference = page.reference orelse return null;
        const own = page.original orelse return null;
        const source = copier.source;
        const raw = try source.resolve(reference, 0);
        if (raw != .dictionary or own != .dictionary or raw.dictionary.len != own.dictionary.len) return null;
        const parent = raw.get("Parent") orelse return null;
        if (parent != .reference) return null;
        const template = (try source.templateOf(reference)) orelse return null;
        if (template.raw.stream) return null;
        const references = try allocator.alloc(parser.Ref, template.references.len);
        var parent_index: ?usize = null;
        for (template.references, references, 0..) |span, *mapped, index| {
            if (span.reference.id == parent.reference.id and span.reference.generation == parent.reference.generation) {
                // Another reference to the parent could be another key's.
                if (parent_index != null) return null;
                parent_index = index;
                mapped.* = span.reference;
            } else mapped.* = copier.references.get(span.reference) orelse return null;
        }
        const result = try allocator.create(CopiedPage);
        result.* = .{
            .template = template,
            .references = references,
            .parent = parent_index orelse return null,
            .original = copy.dictionary,
            .reference = target,
            .size = page.size,
            .origin = page.origin,
            .rotation = page.rotation,
            .boxes = page.boxes,
        };
        return result;
    }

    pub fn getSize(self: *Document, id: u32) !Size {
        return (try self.findPage(id)).size;
    }

    pub fn embedPages(self: *Document, donor: *Document, options: []const embedded_pages.Options, result_allocator: Allocator) ![]embedded_pages.Info {
        if (options.len > std.math.maxInt(u32) - self.embedded.items.len) return error.TooManyEmbeddedPages;
        const results = try result_allocator.alloc(embedded_pages.Info, options.len);
        errdefer result_allocator.free(results);
        if (options.len == 0) return results;
        var temporary = @import("arena.zig").Arena.init(self.allocator);
        defer temporary.deinit();
        const scratch = temporary.allocator();
        const definitions = try scratch.alloc(embedded_pages.Embedded, options.len);
        for (options, definitions, results, 0..) |option, *definition, *result, index| {
            const page = try donor.findPage(option.page);
            const box = option.bounding_box orelse embedded_pages.BoundingBox{ .left = 0, .bottom = 0, .right = page.size.width, .top = page.size.height };
            const matrix = option.transformation_matrix orelse [6]f64{ 1, 0, 0, 1, -box.left, -box.bottom };
            try validNumbers(&.{ box.left, box.bottom, box.right, box.top, box.right - box.left, box.top - box.bottom });
            try validNumbers(&matrix);
            definition.* = .{ .source = if (self == donor) page.id else null, .box = box, .matrix = matrix };
            result.* = .{ .id = @intCast(self.embedded.items.len + index), .width = box.right - box.left, .height = box.top - box.bottom };
        }
        try self.embedded.ensureUnusedCapacity(self.allocator, options.len);
        const batch = try self.newImportBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        for (definitions) |*definition| definition.reference = (try batch.graph.add(.null)).reference;
        if (self != donor) {
            var source_snapshot = try donor.buildSnapshot(scratch);
            const bytes = try source_snapshot.graph.save(scratch);
            const source = try parser.Source.load(scratch, bytes);
            defer source.deinit(scratch);
            var copier = Copier{ .source = source, .destination = &batch.graph };
            for (options, definitions) |option, *definition| {
                const reference = source_snapshot.pages.get(option.page).?;
                definition.original = try copier.copy(try source.dereference(reference), 0);
            }
        }
        try self.imports.append(self.allocator, batch);
        self.embedded.appendSliceAssumeCapacity(definitions);
        return results;
    }

    fn newImportBatch(self: *Document) !*ImportBatch {
        const batch = try self.allocator.create(ImportBatch);
        batch.* = .{ .arena = .init(self.allocator), .graph = undefined };
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        const allocator = batch.arena.allocator();
        const max_id = self.contextObjectLimit();
        batch.graph = .{ .allocator = allocator, .trailer = .{ .dictionary = &.{} }, .max_id = max_id };
        return batch;
    }

    pub fn contextObjectLimit(self: *const Document) u32 {
        var max_id = self.context_max_id;
        if (self.source) |source| max_id = @max(max_id, source.max_id);
        // Batches are only appended, and only the last one still changes
        // (a copier session adds to it): the others' largest number is
        // remembered, so a call does not visit every batch.
        const items = self.imports.items;
        const settled = if (items.len == 0) 0 else items.len - 1;
        const mutable = @constCast(self);
        if (self.imports_limit.count > settled) mutable.imports_limit = .{};
        var memo = self.imports_limit;
        for (items[memo.count..settled]) |previous| memo.max_id = @max(memo.max_id, previous.graph.max_id);
        memo.count = settled;
        mutable.imports_limit = memo;
        max_id = @max(max_id, memo.max_id);
        for (items[settled..]) |previous| max_id = @max(max_id, previous.graph.max_id);
        return max_id;
    }

    pub fn nextContextReference(self: *Document) !parser.Ref {
        const current = self.contextObjectLimit();
        if (current == std.math.maxInt(u32)) return error.TooManyObjects;
        self.context_max_id = current + 1;
        return .{ .id = self.context_max_id };
    }

    pub fn claimContextReference(self: *Document, reference: parser.Ref) void {
        self.context_max_id = @max(self.context_max_id, reference.id);
    }

    const ContextEntry = struct { generation: u16, stream: bool, value: parser.Object, summary: parser.objects.Summary = .unknown };

    fn contextEntry(self: *const Document, id: u32) ?ContextEntry {
        var result: ?ContextEntry = null;
        if (self.source) |source| if (source.entries.get(id)) |entry| {
            if (entry.active) {
                // Source objects are parsed on first use; unreadable ones read as null.
                const read = source.resolveSummarized(.{ .id = id, .generation = entry.generation }, 0) catch parser.Source.Summarized{ .value = .null };
                result = .{ .generation = entry.generation, .stream = read.value == .stream, .value = read.value, .summary = read.summary };
            }
        };
        const items = self.imports.items;
        // The last settled batch that writes or removes `id` decides, then
        // the last batch (see contextObjectLimit): found through an index
        // instead of a visit to every batch.
        const settled = if (items.len == 0) 0 else items.len - 1;
        var first: usize = 0;
        if (@constCast(self).settledWrites(settled)) |writes| {
            if (writes.get(id)) |index| result = batchEntry(items[index], id, result);
            first = settled;
        } else |_| {}
        for (items[first..]) |batch| result = batchEntry(batch, id, result);
        return result;
    }

    fn batchEntry(batch: *const ImportBatch, id: u32, previous: ?ContextEntry) ?ContextEntry {
        var result = previous;
        if (batch.graph.entries.get(id)) |entry| result = .{ .generation = entry.generation, .stream = entry.value == .stream, .value = entry.value };
        if (batch.removed.contains(id)) result = null;
        return result;
    }

    /// Object number -> the last of the first `settled` import batches that
    /// writes or removes it.
    fn settledWrites(self: *Document, settled: usize) !*const std.AutoHashMapUnmanaged(u32, u32) {
        const index = &self.batch_writes;
        if (index.count > settled) {
            index.map.clearRetainingCapacity();
            index.count = 0;
        }
        while (index.count < settled) : (index.count += 1) {
            const batch = self.imports.items[index.count];
            const position: u32 = @intCast(index.count);
            try index.map.ensureUnusedCapacity(self.allocator, batch.graph.entries.count() + batch.removed.count());
            var entries = batch.graph.entries.iterator();
            while (entries.next()) |entry| index.map.putAssumeCapacity(entry.key_ptr.*, position);
            var removed = batch.removed.keyIterator();
            while (removed.next()) |id| index.map.putAssumeCapacity(id.*, position);
        }
        return &index.map;
    }

    pub fn contextObjectState(self: *const Document, reference: parser.Ref) !u32 {
        const entry = self.contextEntry(reference.id) orelse return 0;
        return if (entry.generation == reference.generation) 2 else 1;
    }

    pub fn contextObjectIsStream(self: *const Document, reference: parser.Ref) bool {
        const entry = self.contextEntry(reference.id) orelse return false;
        return entry.generation == reference.generation and entry.stream;
    }

    fn managedReference(self: *const Document, reference: parser.Ref) bool {
        if (self.frozen.count() != 0 and self.frozenObject(reference)) return false;
        if (self.managed_token != 0) {
            // The index is a memo; documents are never in read-only memory.
            const mutable = @constCast(self);
            if (mutable.ensureManagedIndex()) |_| return self.managed_index.contains(reference) else |_| {}
        }
        return self.scanManagedReference(reference);
    }

    fn ensureManagedIndex(self: *Document) !void {
        if (self.managed_index_token == self.managed_token) return;
        self.managed_index_token = 0;
        self.managed_index.clearRetainingCapacity();
        const index = &self.managed_index;
        const allocator = self.allocator;
        for (self.registry.items) |page| if (page.reference) |current| try index.put(allocator, current, {});
        for (self.standard_references) |optional| if (optional) |current| try index.put(allocator, current, {});
        for (self.aliases.items) |alias| try index.put(allocator, alias.reference, {});
        for (self.custom.items) |font| if (font.reference) |current| try index.put(allocator, current, {});
        for (self.images.items) |image| if (image.reference) |current| try index.put(allocator, current, {});
        for (self.embedded.items) |page| try index.put(allocator, page.reference, {});
        self.managed_index_token = self.managed_token;
    }

    fn scanManagedReference(self: *const Document, reference: parser.Ref) bool {
        for (self.registry.items) |page| if (page.reference) |current| if (std.meta.eql(current, reference)) return true;
        for (self.standard_references) |optional| if (optional) |current| if (std.meta.eql(current, reference)) return true;
        for (self.aliases.items) |alias| if (std.meta.eql(alias.reference, reference)) return true;
        for (self.custom.items) |font| if (font.reference) |current| if (std.meta.eql(current, reference)) return true;
        for (self.images.items) |image| if (image.reference) |current| if (std.meta.eql(current, reference)) return true;
        for (self.embedded.items) |page| if (std.meta.eql(page.reference, reference)) return true;
        return false;
    }

    pub fn readContextScalar(self: *const Document, allocator: Allocator, reference: parser.Ref) !ContextScalar {
        const entry = self.contextEntry(reference.id) orelse return .{};
        if (entry.generation != reference.generation) return .{};
        if (entry.value == .null and self.managedReference(reference)) return .{ .kind = .Unsupported };
        return self.contextScalar(allocator, entry.value);
    }

    fn contextScalar(self: *const Document, allocator: Allocator, value: parser.Object) !ContextScalar {
        return switch (value) {
            .null => .{ .kind = .Null },
            .boolean => |flag| .{ .kind = .Boolean, .flag = flag },
            .integer => |number| .{ .kind = .Number, .number = @floatFromInt(number) },
            .real => |number| .{ .kind = .Number, .number = number },
            .reference => |target| .{ .kind = .Reference, .reference = target },
            .name => |name| .{ .kind = .Name, .data = try allocator.dupe(u8, name) },
            .string => |data| blk: {
                if (stringFormat(self, @intFromPtr(data.ptr))) |format| break :blk .{ .kind = if (format.literal) .Literal else .Hex, .data = try allocator.dupe(u8, format.raw) };
                var output: Writer.Allocating = .init(allocator);
                defer output.deinit();
                for (data) |byte| try output.writer.print("{X:0>2}", .{byte});
                break :blk .{ .kind = .Hex, .data = try output.toOwnedSlice() };
            },
            else => .{ .kind = .Unsupported },
        };
    }

    /// Whether `reference` is a stored stream whose bytes are `bytes`, for
    /// the JS context to check a lent stream without keeping a copy.
    pub fn contextStreamMatches(self: *const Document, reference: parser.Ref, bytes: []const u8) bool {
        const entry = self.contextEntry(reference.id) orelse return false;
        if (entry.generation != reference.generation or entry.value != .stream) return false;
        return std.mem.eql(u8, entry.value.stream.data, bytes);
    }

    pub fn readContextObject(self: *const Document, allocator: Allocator, reference: parser.Ref) ![]ContextNode {
        const entry = self.contextEntry(reference.id);
        var nodes: std.ArrayList(ContextNode) = .empty;
        errdefer {
            for (nodes.items) |node| allocator.free(node.value.data);
            nodes.deinit(allocator);
        }
        if (entry == null or entry.?.generation != reference.generation) {
            try nodes.append(allocator, .{ .value = .{} });
        } else if (self.managedReference(reference)) {
            try nodes.append(allocator, .{ .value = .{ .kind = .Unsupported } });
        } else try self.contextNodes(allocator, &nodes, entry.?.value, 0);
        return nodes.toOwnedSlice(allocator);
    }

    fn structureDictionary(value: parser.Object) bool {
        if (value != .dictionary) return false;
        const kind = value.get("Type") orelse return false;
        if (kind != .name) return false;
        return parser.objects.isName(kind.name, "Page") or parser.objects.isName(kind.name, "Pages") or parser.objects.isName(kind.name, "Catalog");
    }

    // ------------------------------------------------------------ graph view
    //
    // The document as it would be saved right now (pages, fonts, images and
    // the page tree synthesized), read by the JS object model. Built on
    // demand and kept until the JS side invalidates it after a change.

    pub fn dropGraphView(self: *Document) void {
        if (self.graph_view) |view| {
            view.arena.deinit();
            self.allocator.destroy(view);
            self.graph_view = null;
            self.graph_views_dropped +%= 1;
        }
    }

    fn graphView(self: *Document) !*GraphView {
        if (self.graph_view) |view| return view;
        const view = try self.allocator.create(GraphView);
        view.* = .{ .arena = .init(self.allocator), .graph = undefined };
        errdefer {
            view.arena.deinit();
            self.allocator.destroy(view);
        }
        self.synthetic_base = graph_synthetic_base;
        defer self.synthetic_base = 0;
        const built = try self.buildSnapshot(view.arena.allocator());
        view.graph = built.graph;
        view.pages = built.pages;
        view.tree = built.tree;
        self.graph_view = view;
        return view;
    }

    pub fn graphObject(self: *Document, allocator: Allocator, reference: parser.Ref) ![]ContextNode {
        const view = try self.graphView();
        var nodes: std.ArrayList(ContextNode) = .empty;
        errdefer {
            for (nodes.items) |node| allocator.free(node.value.data);
            nodes.deinit(allocator);
        }
        const entry = try view.graph.get(reference.id);
        if (entry == null or entry.?.generation != reference.generation) {
            try nodes.append(allocator, .{ .value = .{} });
        } else try self.graphNodes(allocator, &nodes, entry.?.value, 0);
        return nodes.toOwnedSlice(allocator);
    }

    pub fn graphReferences(self: *Document, allocator: Allocator) ![]parser.Ref {
        const view = try self.graphView();
        const ids = try view.graph.sortedIds(allocator);
        defer allocator.free(ids);
        const result = try allocator.alloc(parser.Ref, ids.len);
        for (ids, result) |id, *reference| reference.* = .{ .id = id, .generation = view.graph.generationOf(id) orelse 0 };
        return result;
    }

    /// The trailer of the graph view, as context nodes (pdf-lib's
    /// `context.trailerInfo`).
    pub fn graphTrailer(self: *Document, allocator: Allocator) ![]ContextNode {
        const view = try self.graphView();
        var nodes: std.ArrayList(ContextNode) = .empty;
        errdefer {
            for (nodes.items) |node| allocator.free(node.value.data);
            nodes.deinit(allocator);
        }
        try self.graphNodes(allocator, &nodes, view.graph.trailer, 0);
        return nodes.toOwnedSlice(allocator);
    }

    pub fn graphRoot(self: *Document) !parser.Ref {
        const view = try self.graphView();
        const root = view.graph.trailer.get("Root") orelse return error.MissingCatalog;
        if (root != .reference) return error.MissingCatalog;
        return root.reference;
    }

    /// Gives the catalog a stored object (new documents synthesize it at
    /// save), so that entries written from JS persist.
    pub fn ensureCatalogObject(self: *Document) !parser.Ref {
        var arena = @import("arena.zig").Arena.init(self.allocator);
        defer arena.deinit();
        var snapshot = try self.baseSnapshot(arena.allocator());
        if (snapshot.trailer.get("Root")) |root| if (root == .reference and snapshot.contains(root.reference.id)) return root.reference;
        const batch = try self.newImportBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        const reference = try self.reserveReference();
        const owned = batch.arena.allocator();
        try batch.graph.entries.put(owned, reference.id, .{ .generation = reference.generation, .value = try makeDictionary(owned, &.{.{ .key = "Type", .value = .{ .name = "Catalog" } }}) });
        batch.graph.max_id = @max(batch.graph.max_id, reference.id);
        batch.graph.trailer = try parser.put(owned, batch.graph.trailer, "Root", .{ .reference = reference });
        try self.imports.append(self.allocator, batch);
        self.dropGraphView();
        return reference;
    }

    /// Writes one catalog entry edited from JS on top of the current catalog.
    /// Pages is managed natively and ignored.
    pub fn setCatalogEntry(self: *Document, key: []const u8, data: ?[]const u8) !void {
        if (std.mem.eql(u8, key, "Pages")) return;
        const root = try self.ensureCatalogObject();
        const current = (self.contextEntry(root.id) orelse return error.MissingCatalog).value;
        const batch = try self.newImportBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        const owned = batch.arena.allocator();
        const catalog = if (current == .dictionary) current else parser.Object{ .dictionary = &.{} };
        const updated = if (data) |bytes| blk: {
            var reader = parser.objects.Parser{ .allocator = owned, .data = try owned.dupe(u8, bytes), .string_formats = &batch.graph.string_formats };
            break :blk try parser.put(owned, catalog, try owned.dupe(u8, key), try self.materializeValue(try reader.value(0)));
        } else try parser.omit(owned, catalog, &.{key});
        try batch.graph.entries.put(owned, root.id, .{ .generation = root.generation, .value = updated });
        batch.graph.max_id = @max(batch.graph.max_id, root.id);
        try self.imports.append(self.allocator, batch);
        self.dropGraphView();
    }

    /// Writes one entry of a page dictionary edited from JS. Page geometry
    /// keys update the page model; Type and Parent are managed natively and
    /// ignored. Contents replaces the page's content: what the engine drew
    /// becomes the page's own objects first (see materializePage).
    pub fn setPageEntry(self: *Document, id: u32, key: []const u8, data: ?[]const u8) !void {
        _ = try self.findPage(id);
        if (std.mem.eql(u8, key, "Type") or std.mem.eql(u8, key, "Parent")) return;
        if (std.mem.eql(u8, key, "Contents")) return self.setPageContents(id, data);
        const batch = try self.newImportBatch();
        self.imports.append(self.allocator, batch) catch |failure| {
            batch.arena.deinit();
            self.allocator.destroy(batch);
            return failure;
        };
        const owned = batch.arena.allocator();
        const parsed: ?parser.Object = if (data) |bytes| blk: {
            var reader = parser.objects.Parser{ .allocator = owned, .data = try owned.dupe(u8, bytes), .string_formats = &batch.graph.string_formats };
            break :blk try reader.value(0);
        } else null;
        // Resources read from the graph view list the fonts, images and
        // graphics states the page model adds itself; those entries are
        // synthesized again on every save, so only the rest is kept.
        const kept = if (parsed) |object| if (std.mem.eql(u8, key, "Resources")) try withoutSynthetic(owned, object) else object else null;
        const value = if (kept) |object| try self.materializeValue(object) else null;
        const page = try self.findPage(id);
        self.dropGraphView();
        if (std.mem.eql(u8, key, "MediaBox")) {
            const box = try boxFromObject(try self.numbersOf(owned, value orelse return error.InvalidPageBox));
            page.origin = .{ box.x, box.y };
            page.size = .{ .width = box.width, .height = box.height };
            return;
        }
        for (box_keys, 0..) |name, index| if (std.mem.eql(u8, key, name)) {
            page.boxes[index] = if (value) |object| try boxFromObject(try self.numbersOf(owned, object)) else null;
            return;
        };
        if (std.mem.eql(u8, key, "Rotate")) {
            page.rotation = if (value) |object| switch (self.contextValue(object)) {
                .integer => |number| std.math.cast(i32, number) orelse return error.InvalidPageRotation,
                .real => |number| if (std.math.isFinite(number) and @abs(number) < 1e9) @intFromFloat(number) else return error.InvalidPageRotation,
                else => return error.InvalidPageRotation,
            } else self.treeRotation();
            page.own_rotation = value != null;
            return;
        }
        const original = page.original orelse parser.Object{ .dictionary = &.{} };
        page.original = if (value) |object| try parser.put(owned, original, try owned.dupe(u8, key), object) else try parser.omit(owned, original, &.{key});
        if (std.mem.eql(u8, key, "Annots")) page.form_annots = null;
    }

    /// A box or matrix read through references to its numbers.
    fn numbersOf(self: *const Document, allocator: Allocator, value: parser.Object) !parser.Object {
        const resolved = self.contextValue(value);
        if (resolved != .array) return resolved;
        const items = try allocator.alloc(parser.Object, resolved.array.len);
        for (resolved.array, items) |item, *target| target.* = self.contextValue(item);
        return .{ .array = items };
    }

    fn setPageContents(self: *Document, id: u32, data: ?[]const u8) !void {
        try self.commitAnnotationTransforms();
        var materializer = try self.startMaterializer();
        errdefer materializer.abort();
        try materializer.takePage(id);
        const owned = materializer.batch.arena.allocator();
        const update = &materializer.page_updates.items[materializer.page_updates.items.len - 1];
        if (data) |bytes| {
            var reader = parser.objects.Parser{ .allocator = owned, .data = try owned.dupe(u8, bytes), .string_formats = &materializer.batch.graph.string_formats };
            const value = try materializer.value(try reader.value(0), 0);
            update.original = try parser.put(owned, update.original, "Contents", value);
        } else update.original = try parser.omit(owned, update.original, &.{"Contents"});
        try materializer.finish();
    }

    /// The page tree's root as JS edited it: Kids sets the pages (new page
    /// dictionaries among them become pages), other entries are kept on the
    /// root; Type, Count and Parent are the engine's.
    pub fn setPageTreeEntry(self: *Document, key: []const u8, data: ?[]const u8) !void {
        if (std.mem.eql(u8, key, "Type") or std.mem.eql(u8, key, "Count") or std.mem.eql(u8, key, "Parent")) return;
        const batch = try self.newImportBatch();
        self.imports.append(self.allocator, batch) catch |failure| {
            batch.arena.deinit();
            self.allocator.destroy(batch);
            return failure;
        };
        const owned = batch.arena.allocator();
        const parsed: ?parser.Object = if (data) |bytes| blk: {
            var reader = parser.objects.Parser{ .allocator = owned, .data = try owned.dupe(u8, bytes), .string_formats = &batch.graph.string_formats };
            break :blk try reader.value(0);
        } else null;
        const value = if (parsed) |object| try self.materializeValue(object) else null;
        self.dropGraphView();
        if (std.mem.eql(u8, key, "Kids")) return self.setPageTreeKids(value orelse .{ .array = &.{} });
        const current: parser.Object = .{ .dictionary = self.tree_entries };
        const updated = if (value) |object| try parser.put(owned, current, try owned.dupe(u8, key), object) else try parser.omit(owned, current, &.{key});
        self.tree_entries = updated.dictionary;
        if (std.mem.eql(u8, key, "Rotate")) {
            const rotation = self.treeRotation();
            for (self.registry.items) |page| if (!page.own_rotation) {
                page.rotation = rotation;
            };
        }
    }

    /// The page tree root's /Rotate, which pages without their own inherit;
    /// 0 when it has none or one that is not a multiple of 90.
    fn treeRotation(self: *const Document) i32 {
        const raw = (parser.Object{ .dictionary = self.tree_entries }).get("Rotate") orelse return 0;
        const angle: f64 = switch (self.contextValue(raw)) {
            .integer => |number| @floatFromInt(number),
            .real => |number| number,
            else => return 0,
        };
        if (!std.math.isFinite(angle) or @abs(angle) > 1e9 or @mod(angle, 90) != 0) return 0;
        return @intFromFloat(angle);
    }

    /// The document's pages become those `kids` lists, in order: pages of
    /// the document by reference, and page dictionaries (or page tree
    /// nodes) written from JS, which become pages.
    fn setPageTreeKids(self: *Document, kids: parser.Object) !void {
        const list = self.contextValue(kids);
        if (list != .array) return error.InvalidPageTree;
        var order: std.ArrayList(*Page) = .empty;
        defer order.deinit(self.allocator);
        var seen: parser.IdMap(void) = .empty;
        defer seen.deinit(self.allocator);
        for (list.array) |kid| try self.collectTreeKid(kid, @splat(null), &order, &seen, 0);
        try self.pages.ensureTotalCapacity(self.allocator, order.items.len);
        self.pages.clearRetainingCapacity();
        self.pages.appendSliceAssumeCapacity(order.items);
    }

    fn collectTreeKid(self: *Document, kid: parser.Object, inherited: [4]?parser.Object, order: *std.ArrayList(*Page), seen: *parser.IdMap(void), depth: usize) !void {
        if (depth >= 128) return error.PageTreeTooDeep;
        if (kid == .reference) {
            for (self.registry.items) |page| if (page.reference) |current| if (std.meta.eql(current, kid.reference)) {
                return order.append(self.allocator, page);
            };
            if (seen.contains(kid.reference.id)) return error.CyclicPageTree;
            try seen.put(self.allocator, kid.reference.id, {});
        }
        defer if (kid == .reference) {
            _ = seen.remove(kid.reference.id);
        };
        const node = self.contextValue(kid);
        // A kid that is not a page or page tree node is left out, as
        // pdf-lib's page tree walk skips what it cannot read.
        if (node != .dictionary) return;
        const kind = self.contextValue(node.get("Type") orelse return);
        if (kind != .name) return;
        const keys = [_][]const u8{ "MediaBox", "Resources", "Rotate", "CropBox" };
        var attributes = inherited;
        for (keys, 0..) |key, index| if (node.get(key)) |attribute| {
            attributes[index] = attribute;
        };
        if (std.mem.eql(u8, kind.name, "Pages")) {
            const children = self.contextValue(node.get("Kids") orelse return);
            if (children != .array) return;
            for (children.array) |child| try self.collectTreeKid(child, attributes, order, seen, depth + 1);
            return;
        }
        if (!std.mem.eql(u8, kind.name, "Page")) return;
        try order.ensureUnusedCapacity(self.allocator, 1);
        order.appendAssumeCapacity(try self.adoptPage(kid, node, attributes));
    }

    /// A page dictionary from the document's objects as a page of the
    /// document (its inherited attributes written into it, as loading does).
    fn adoptPage(self: *Document, raw: parser.Object, dictionary: parser.Object, attributes: [4]?parser.Object) !*Page {
        const batch = try self.newImportBatch();
        self.imports.append(self.allocator, batch) catch |failure| {
            batch.arena.deinit();
            self.allocator.destroy(batch);
            return failure;
        };
        const owned = batch.arena.allocator();
        const keys = [_][]const u8{ "MediaBox", "Resources", "Rotate", "CropBox" };
        var node = dictionary;
        for (keys, attributes) |key, attribute| if (attribute) |value| {
            node = try parser.put(owned, node, key, value);
        };
        const media = boxFromObject(try self.numbersOf(owned, node.get("MediaBox") orelse .null)) catch Box{ .x = 0, .y = 0, .width = 612, .height = 792 };
        if (self.next_id == std.math.maxInt(u32)) return error.TooManyPages;
        try validSize(media.width, media.height);
        const page = try createPage(self.allocator);
        errdefer destroyPage(self.allocator, page);
        try self.registry.ensureUnusedCapacity(self.allocator, 1);
        page.* = .{ .id = self.next_id, .size = .{ .width = media.width, .height = media.height }, .origin = .{ media.x, media.y }, .original = node, .reference = if (raw == .reference) raw.reference else null, .prefixes_pending = true };
        for (box_keys, 0..) |key, index| if (node.get(key)) |value| {
            page.boxes[index] = boxFromObject(try self.numbersOf(owned, value)) catch null;
        };
        page.rotation = self.treeRotation();
        if (node.get("Rotate")) |value| switch (self.contextValue(value)) {
            .integer => |number| if (@mod(number, 90) == 0) {
                page.rotation = std.math.cast(i32, number) orelse 0;
                page.own_rotation = true;
            },
            else => {},
        };
        self.registry.appendAssumeCapacity(page);
        self.next_id += 1;
        return page;
    }

    /// The page tree's reference in the graph view, as JS reads it.
    pub fn pageTreeReference(self: *Document) !parser.Ref {
        return (try self.graphView()).tree;
    }

    fn reservedTreeReference(self: *Document) !parser.Ref {
        if (self.tree_reference) |reference| return reference;
        const reference = try self.reserveReference();
        self.tree_reference = reference;
        return reference;
    }

    /// What an object JS writes or deletes is to the engine:
    /// 0 none, 1 a stored object, 2 a stored object of another generation,
    /// 3 a page, 4 the catalog, 5 the page tree, 6 a managed font, image or
    /// embedded page, 7 an object the engine generates for the graph view.
    pub fn contextObjectRole(self: *Document, reference: parser.Ref) !u32 {
        for (self.registry.items) |page| if (page.reference) |current| if (std.meta.eql(current, reference)) return 3;
        if (self.tree_reference) |tree| if (std.meta.eql(tree, reference)) return 5;
        if (reference.id >= graph_synthetic_base) {
            const view = try self.graphView();
            if (std.meta.eql(view.tree, reference)) return 5;
            if (view.graph.trailer.get("Root")) |root| if (root == .reference and std.meta.eql(root.reference, reference)) return 4;
            const entry = (try view.graph.get(reference.id)) orelse return 0;
            return if (entry.generation == reference.generation) 7 else 0;
        }
        if (self.managedReference(reference)) return 6;
        const entry = self.contextEntry(reference.id) orelse return 0;
        if (entry.generation != reference.generation) return 2;
        if (self.rootReference()) |root| if (std.meta.eql(root, reference)) return 4;
        return 1;
    }

    fn rootReference(self: *const Document) ?parser.Ref {
        var index = self.imports.items.len;
        while (index > 0) {
            index -= 1;
            if (self.imports.items[index].graph.trailer.get("Root")) |root| if (root == .reference) return root.reference;
        }
        if (self.source) |source| if (source.trailer.get("Root")) |root| if (root == .reference) return root.reference;
        return null;
    }

    fn frozenObject(self: *const Document, reference: parser.Ref) bool {
        const value = self.frozen.get(reference) orelse return false;
        if (value == 0) return true;
        for (self.custom.items) |font| if (font.reference) |current| if (std.meta.eql(current, reference)) return font.revision +% 1 == value;
        return false;
    }

    /// A managed font, image or embedded page edited from JS: its object as
    /// generated now is stored (with what it references), and written
    /// from then on instead of being generated.
    pub fn freezeManaged(self: *Document, reference: parser.Ref) !void {
        if (!self.managedReference(reference)) return;
        for (self.registry.items) |page| if (page.reference) |current| if (std.meta.eql(current, reference)) return error.InvalidObjectNumber;
        var materializer = try self.startMaterializer();
        errdefer materializer.abort();
        try materializer.freeze(reference);
        try materializer.finish();
    }

    /// An object the engine generates (numbered from graph_synthetic_base
    /// in the graph view) edited or deleted from JS: what generates it
    /// (a page's content and resources, a managed font or image) becomes
    /// stored objects, and the stored copy of the object is returned.
    pub fn materializeSynthetic(self: *Document, reference: parser.Ref) !parser.Ref {
        if (reference.id < graph_synthetic_base) return reference;
        try self.commitAnnotationTransforms();
        var materializer = try self.startMaterializer();
        errdefer materializer.abort();
        const view = materializer.view;
        if (std.meta.eql(view.tree, reference)) return error.InvalidObjectNumber;
        var owner: ?u32 = null;
        for (self.pages.items) |page| {
            const emitted = view.pages.get(page.id) orelse continue;
            if (try self.reachesSynthetic(view, emitted, reference)) {
                owner = page.id;
                break;
            }
        }
        if (owner) |id| try materializer.takePage(id) else {
            var managed: ?parser.Ref = null;
            for (self.standard_references) |optional| if (optional) |current| if (managed == null and try self.reachesSynthetic(view, .{ .reference = current }, reference)) {
                managed = current;
            };
            for (self.custom.items) |font| if (font.reference) |current| if (managed == null and try self.reachesSynthetic(view, .{ .reference = current }, reference)) {
                managed = current;
            };
            for (self.images.items) |image| if (image.reference) |current| if (managed == null and try self.reachesSynthetic(view, .{ .reference = current }, reference)) {
                managed = current;
            };
            for (self.embedded.items) |definition| if (managed == null and try self.reachesSynthetic(view, .{ .reference = definition.reference }, reference)) {
                managed = definition.reference;
            };
            if (managed) |current| if (self.managedReference(current)) try materializer.freeze(current);
        }
        const mapped = try materializer.reference(reference, 0);
        try materializer.finish();
        return mapped;
    }

    /// Whether `start` reaches `target` through objects the graph view
    /// generated (references below graph_synthetic_base end the walk).
    fn reachesSynthetic(self: *Document, view: *GraphView, start: parser.Object, target: parser.Ref) !bool {
        var visited: parser.IdMap(void) = .empty;
        defer visited.deinit(self.allocator);
        return reachesFrom(self.allocator, view, start, target, &visited, 0, true);
    }

    fn reachesFrom(allocator: Allocator, view: *GraphView, value: parser.Object, target: parser.Ref, visited: *parser.IdMap(void), depth: usize, first: bool) !bool {
        if (depth >= 256) return false;
        switch (value) {
            .reference => |reference| {
                if (std.meta.eql(reference, target)) return true;
                if (!first and reference.id < graph_synthetic_base) return false;
                if (visited.contains(reference.id)) return false;
                try visited.put(allocator, reference.id, {});
                const entry = (try view.graph.get(reference.id)) orelse return false;
                return reachesFrom(allocator, view, entry.value, target, visited, depth + 1, false);
            },
            .array => |items| for (items) |item| if (try reachesFrom(allocator, view, item, target, visited, depth + 1, false)) return true,
            .dictionary => |entries| for (entries) |entry| {
                // A page's /Parent leads to every page.
                if (std.mem.eql(u8, entry.key, "Parent")) continue;
                if (try reachesFrom(allocator, view, entry.value, target, visited, depth + 1, false)) return true;
            },
            .stream => |stream| for (stream.dictionary) |entry| if (try reachesFrom(allocator, view, entry.value, target, visited, depth + 1, false)) return true,
            else => {},
        }
        return false;
    }

    /// `value` with every reference to an object the graph view generated
    /// replaced by a stored copy of it (pages and the page tree by their
    /// own numbers), for values JS writes.
    fn materializeValue(self: *Document, value: parser.Object) !parser.Object {
        if (!hasSyntheticReference(value, 0)) return value;
        try self.commitAnnotationTransforms();
        var materializer = try self.startMaterializer();
        errdefer materializer.abort();
        const result = try materializer.value(value, 0);
        try materializer.finish();
        return result;
    }

    fn hasSyntheticReference(value: parser.Object, depth: usize) bool {
        if (depth >= 128) return false;
        return switch (value) {
            .reference => |reference| reference.id >= graph_synthetic_base,
            .array => |items| for (items) |item| {
                if (hasSyntheticReference(item, depth + 1)) break true;
            } else false,
            .dictionary => |entries| for (entries) |entry| {
                if (hasSyntheticReference(entry.value, depth + 1)) break true;
            } else false,
            .stream => |stream| for (stream.dictionary) |entry| {
                if (hasSyntheticReference(entry.value, depth + 1)) break true;
            } else false,
            else => false,
        };
    }

    /// Scaled annotations (scalePage, scaleAnnotations) written as objects,
    /// so a page's annotations can be read and kept as they are now.
    fn commitAnnotationTransforms(self: *Document) !void {
        if (self.annotation_transforms.items.len == 0) return;
        const batch = try self.newFormBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        var overrides = try self.stageWidgetAnnotations(&batch.graph);
        _ = &overrides;
        try self.commitWidgetBatch(batch, &overrides);
        self.dropGraphView();
    }

    fn startMaterializer(self: *Document) !Materializer {
        const view = try self.graphView();
        const batch = try self.newImportBatch();
        return .{ .document = self, .view = view, .batch = batch };
    }

    /// Copies objects the graph view generated into stored objects.
    const Materializer = struct {
        document: *Document,
        view: *GraphView,
        batch: *ImportBatch,
        map: parser.IdMap(parser.Ref) = .empty,
        page_updates: std.ArrayList(PageUpdate) = .empty,
        frozen: std.ArrayList(Frozen) = .empty,

        const PageUpdate = struct { page: *Page, original: parser.Object };
        const Frozen = struct { reference: parser.Ref, revision: u32 };

        fn allocator(self: *Materializer) Allocator {
            return self.batch.arena.allocator();
        }

        fn abort(self: *Materializer) void {
            self.batch.arena.deinit();
            self.document.allocator.destroy(self.batch);
        }

        fn finish(self: *Materializer) !void {
            const document = self.document;
            try document.imports.ensureUnusedCapacity(document.allocator, 1);
            try document.frozen.ensureUnusedCapacity(document.allocator, @intCast(self.frozen.items.len));
            document.imports.appendAssumeCapacity(self.batch);
            for (self.frozen.items) |item| document.frozen.putAssumeCapacity(item.reference, item.revision);
            for (self.page_updates.items) |update| {
                const page = update.page;
                page.original = update.original;
                page.contents.clearRetainingCapacity();
                page.boundaries.clearRetainingCapacity();
                page.transforms.clearRetainingCapacity();
                page.states.clearRetainingCapacity();
                page.image_ids.clearRetainingCapacity();
                page.embedded_ids.clearRetainingCapacity();
                page.selected_fonts.clearRetainingCapacity();
                page.form_annots = null;
                page.form_xobjects = null;
                page.copied_text = null;
                page.prefixes_pending = true;
            }
            document.dropGraphView();
        }

        /// The stored reference for `source`: itself unless the graph view
        /// generated it.
        fn reference(self: *Materializer, source: parser.Ref, depth: usize) anyerror!parser.Ref {
            if (source.id < graph_synthetic_base) return source;
            if (self.map.get(source.id)) |mapped| return mapped;
            const document = self.document;
            const mapped: parser.Ref = blk: {
                if (std.meta.eql(source, self.view.tree)) break :blk try document.reservedTreeReference();
                var pages = self.view.pages.iterator();
                while (pages.next()) |entry| if (entry.value_ptr.* == .reference and std.meta.eql(entry.value_ptr.reference, source)) {
                    break :blk try document.pageReference(entry.key_ptr.*);
                };
                const entry = (try self.view.graph.get(source.id)) orelse return error.MissingPdfObject;
                if (entry.generation != source.generation) return error.MissingPdfObject;
                const target = try document.nextContextReference();
                try self.map.put(self.allocator(), source.id, target);
                const copied = try self.value(entry.value, depth + 1);
                try self.batch.graph.entries.put(self.allocator(), target.id, .{ .generation = 0, .value = copied });
                self.batch.graph.max_id = @max(self.batch.graph.max_id, target.id);
                return target;
            };
            try self.map.put(self.allocator(), source.id, mapped);
            return mapped;
        }

        /// `source` copied, its references to generated objects stored.
        fn value(self: *Materializer, source: parser.Object, depth: usize) anyerror!parser.Object {
            if (depth >= 256) return error.ObjectNestingTooDeep;
            const owned = self.allocator();
            return switch (source) {
                .null, .boolean, .integer, .real => source,
                .reference => |target| .{ .reference = try self.reference(target, depth) },
                .name => |name| .{ .name = try owned.dupe(u8, name) },
                .string => |data| .{ .string = try self.string(data) },
                .array => |items| blk: {
                    const output = try owned.alloc(parser.Object, items.len);
                    for (items, output) |item, *target| target.* = try self.value(item, depth + 1);
                    break :blk .{ .array = output };
                },
                .dictionary => |items| .{ .dictionary = try self.entries(items, depth) },
                .stream => |stream| .{ .stream = .{ .dictionary = try self.entries(stream.dictionary, depth), .data = try owned.dupe(u8, stream.data) } },
            };
        }

        fn entries(self: *Materializer, source: []const parser.objects.Entry, depth: usize) ![]parser.objects.Entry {
            const owned = self.allocator();
            const output = try owned.alloc(parser.objects.Entry, source.len);
            for (source, output) |entry, *target| target.* = .{ .key = try owned.dupe(u8, entry.key), .value = try self.value(entry.value, depth + 1) };
            return output;
        }

        /// Strings keep the form they are written in (a per-document table
        /// keyed by address).
        fn string(self: *Materializer, data: []const u8) ![]const u8 {
            const owned = self.allocator();
            const copy = if (data.len == 0) (try owned.alloc(u8, 1))[0..0] else try owned.dupe(u8, data);
            if (self.view.graph.string_formats.get(@intFromPtr(data.ptr))) |format| {
                try self.batch.graph.string_formats.own.put(owned, @intFromPtr(copy.ptr), .{ .literal = format.literal, .raw = try owned.dupe(u8, format.raw) });
            }
            return copy;
        }

        /// The page's dictionary as the graph view has it becomes the page's
        /// own (content and resources included), the generated parts of the
        /// page model cleared: the page is then edited like a loaded page.
        fn takePage(self: *Materializer, id: u32) !void {
            const document = self.document;
            const page = try document.findPage(id);
            for (self.page_updates.items) |update| if (update.page == page) return;
            const emitted = self.view.pages.get(id) orelse return error.InvalidPageHandle;
            const dictionary = switch (emitted) {
                .reference => |target| ((try self.view.graph.get(target.id)) orelse return error.MissingPdfObject).value,
                else => emitted,
            };
            if (dictionary != .dictionary) return error.InvalidPageTree;
            const owned = self.allocator();
            var kept: std.ArrayList(parser.objects.Entry) = .empty;
            for (dictionary.dictionary) |entry| {
                if (std.mem.eql(u8, entry.key, "Parent")) continue;
                try kept.append(owned, .{ .key = try owned.dupe(u8, entry.key), .value = try self.value(entry.value, 1) });
            }
            // The page's own number, so its annotations' /P stays its own.
            if (emitted == .reference) try self.map.put(owned, emitted.reference.id, try document.pageReference(id));
            try self.page_updates.append(owned, .{ .page = page, .original = .{ .dictionary = try kept.toOwnedSlice(owned) } });
        }

        /// A managed object as generated now, stored at its own number.
        fn freeze(self: *Materializer, target: parser.Ref) !void {
            const document = self.document;
            const entry = (try self.view.graph.get(target.id)) orelse return error.MissingPdfObject;
            const copied = try self.value(entry.value, 0);
            try self.batch.graph.entries.put(self.allocator(), target.id, .{ .generation = target.generation, .value = copied });
            self.batch.graph.max_id = @max(self.batch.graph.max_id, target.id);
            var revision: u32 = 0;
            for (document.custom.items) |font| if (font.reference) |current| if (std.meta.eql(current, target)) {
                revision = font.revision +% 1;
            };
            try self.frozen.append(self.allocator(), .{ .reference = target, .revision = revision });
        }
    };

    fn graphNodes(self: *const Document, allocator: Allocator, nodes: *std.ArrayList(ContextNode), value: parser.Object, depth: usize) anyerror!void {
        if (depth >= 128) return error.ObjectNestingTooDeep;
        switch (value) {
            .stream => |stream| {
                const data = try allocator.dupe(u8, stream.data);
                nodes.append(allocator, .{ .value = .{ .kind = .Stream, .data = data } }) catch |failure| {
                    allocator.free(data);
                    return failure;
                };
                try self.graphNodes(allocator, nodes, .{ .dictionary = stream.dictionary }, depth + 1);
            },
            .array => |values| {
                try nodes.append(allocator, .{ .value = .{ .kind = .Array }, .count = values.len });
                for (values) |child| try self.graphNodes(allocator, nodes, child, depth + 1);
            },
            .dictionary => |entries| {
                try nodes.append(allocator, .{ .value = .{ .kind = .Dictionary }, .count = entries.len });
                for (entries) |child| {
                    try self.appendContextScalar(allocator, nodes, .{ .name = child.key });
                    try self.graphNodes(allocator, nodes, child.value, depth + 1);
                }
            },
            else => try self.appendContextScalar(allocator, nodes, value),
        }
    }

    fn contextNodes(self: *const Document, allocator: Allocator, nodes: *std.ArrayList(ContextNode), value: parser.Object, depth: usize) anyerror!void {
        if (depth >= 128) return error.ObjectNestingTooDeep;
        switch (value) {
            .stream => |stream| {
                const data = try allocator.dupe(u8, stream.data);
                nodes.append(allocator, .{ .value = .{ .kind = .Stream, .data = data } }) catch |failure| {
                    allocator.free(data);
                    return failure;
                };
                try self.contextNodes(allocator, nodes, .{ .dictionary = stream.dictionary }, depth + 1);
            },
            .array => |values| {
                try nodes.append(allocator, .{ .value = .{ .kind = .Array }, .count = values.len });
                for (values) |child| try self.contextNodes(allocator, nodes, child, depth + 1);
            },
            .dictionary => |entries| {
                try nodes.append(allocator, .{ .value = .{ .kind = .Dictionary }, .count = entries.len });
                for (entries) |child| {
                    try self.appendContextScalar(allocator, nodes, .{ .name = child.key });
                    try self.contextNodes(allocator, nodes, child.value, depth + 1);
                }
            },
            else => try self.appendContextScalar(allocator, nodes, value),
        }
    }

    fn appendContextScalar(self: *const Document, allocator: Allocator, nodes: *std.ArrayList(ContextNode), value: parser.Object) !void {
        const scalar = try self.contextScalar(allocator, value);
        errdefer allocator.free(scalar.data);
        try nodes.append(allocator, .{ .value = scalar });
    }

    /// The low-level PDFObjectCopier's copy of `reference` from `donor`'s
    /// context into this one, with everything it references: the objects
    /// as the donor's JS context reads them, numbered here in the order the
    /// JS copier would number them (each object before what it references,
    /// depth first), pages without /Parent and with their inherited entries.
    /// `session` keeps the copier's reference map between calls, so an
    /// object is copied once per copier.
    ///
    /// Objects the donor's JS context has lent out may carry edits it has not
    /// written yet: unless `checked`, a copy reaching any of them copies
    /// nothing and returns `[1, number, generation, ...]` for those objects,
    /// to be checked (and written) first: then it returns null, with those
    /// objects in `context_copy_lent`. Copies are numbered with generation 0.
    pub fn copyContextObject(self: *Document, session: u32, donor: *Document, reference: parser.Ref, checked: bool, donor_token: u64) !?parser.Ref {
        if (self == donor) return error.CopyIntoSameDocument;
        donor.managed_token = donor_token;
        defer donor.managed_token = 0;
        const slot = try self.context_copies.getOrPut(self.allocator, session);
        if (!slot.found_existing) slot.value_ptr.* = .{};
        const state = slot.value_ptr;
        const key = suspendKey(session, reference, false, donor, donor_token);
        if (self.takeSuspendedCopy(key, checked)) |taken| {
            var kept = taken;
            defer kept.deinit(self.allocator);
            var copier = try self.contextCopier(state, donor, true);
            defer copier.batch.graph.max_id = @max(copier.batch.graph.max_id, self.context_max_id);
            try copier.copyPending(kept.pending.items);
            return state.references.get(reference).?;
        }
        if (state.references.get(reference)) |mapped| return mapped;
        var copier = try self.contextCopier(state, donor, checked);
        // A suspended copy's numbers are not the batch's yet.
        defer if (self.suspended_copy == null) {
            copier.batch.graph.max_id = @max(copier.batch.graph.max_id, self.context_max_id);
        };
        if (donor_token != 0) copier.suspend_as = key;
        return copier.copyRoot(reference);
    }

    fn suspendKey(session: u32, root: parser.Ref, page: bool, donor: *Document, donor_token: u64) SuspendKey {
        return .{ .session = session, .root = root, .page = page, .donor = donor, .donor_token = donor_token, .donor_views = donor.graph_views_dropped };
    }

    /// The suspended copy, when it is the copy `key` names and may resume
    /// (a checked retry, nothing numbered since, the donor unchanged: same
    /// version and graph view); any other suspended copy is undone.
    fn takeSuspendedCopy(self: *Document, key: SuspendKey, checked: bool) ?SuspendedCopy {
        var kept = self.suspended_copy orelse return null;
        self.suspended_copy = null;
        const old = kept.key;
        const same = old.session == key.session and old.root.id == key.root.id and old.root.generation == key.root.generation and old.page == key.page and
            old.donor == key.donor and old.donor_token == key.donor_token and old.donor_views == key.donor_views;
        if (checked and same and self.context_max_id == kept.numbered_to) return kept;
        self.undoSuspendedCopy(&kept);
        return null;
    }

    fn undoSuspendedCopy(self: *Document, kept: *SuspendedCopy) void {
        if (self.context_copies.getPtr(kept.key.session)) |state| for (kept.visited.items) |source| {
            _ = state.references.remove(source);
        };
        // (Numbers given out since stay given out.)
        if (self.context_max_id == kept.numbered_to) self.context_max_id = kept.first_number;
        kept.deinit(self.allocator);
    }

    /// Undoes a suspended copy (for a caller that will not retry it).
    pub fn discardSuspendedCopy(self: *Document) void {
        var kept = self.suspended_copy orelse return;
        self.suspended_copy = null;
        self.undoSuspendedCopy(&kept);
    }

    /// The copier for a session's next copy: its import batch (reused while
    /// it is still the last import) and the donor's shared file.
    fn contextCopier(self: *Document, state: *ContextCopy, donor: *Document, checked: bool) !ContextCopier {
        // Consecutive calls of a session add to one batch while nothing
        // else was imported after it.
        const last = if (self.imports.items.len == 0) null else self.imports.items[self.imports.items.len - 1];
        const batch = if (state.batch != null and last == state.batch) reuse: {
            self.dropSnapshotCache();
            break :reuse state.batch.?;
        } else fresh: {
            const created = try self.newImportBatch();
            self.imports.append(self.allocator, created) catch |failure| {
                created.arena.deinit();
                self.allocator.destroy(created);
                return failure;
            };
            state.batch = created;
            break :fresh created;
        };
        self.dropGraphView();
        // Stream data of the donor's own file is shared, not copied: this
        // document keeps that file alive.
        var shared: ?*parser.Source = null;
        if (donor.source) |source| if (sameAllocator(donor.allocator, self.allocator)) {
            if (std.mem.indexOfScalar(*parser.Source, self.shared_sources.items, source) == null) {
                try self.shared_sources.append(self.allocator, source);
                source.retain();
            }
            shared = source;
        };
        return .{ .donor = donor, .target = self, .batch = batch, .references = &state.references, .shared = shared, .checked = checked };
    }

    pub const PageCopyStatus = enum(u8) { copied = 0, lent = 1, unsupported = 2 };

    /// For PDFObjectCopier.copyPDFPage of the page `reference` of the
    /// session's donor (setContextCopySource), whose JS object the caller
    /// found unedited: copies what its entries reach (inherited ones added,
    /// /Parent left out) as copyContextObject does, so that the JS copier
    /// then builds the page itself without asking for each reference.
    /// `output`: a status byte and three zero bytes; when copied, a u32
    /// count and that many (number, generation, copy's number) u32 triples,
    /// little-endian, for the references in the page's entries. `lent`:
    /// nothing was copied (see context_copy_lent); `unsupported`: not a page
    /// the engine reads.
    pub fn copyContextPage(self: *Document, allocator: Allocator, output: *std.ArrayList(u8), session: u32, reference: parser.Ref, checked: bool, donor_token: u64) !PageCopyStatus {
        output.clearRetainingCapacity();
        const state = self.context_copies.getPtr(session) orelse return error.UnknownCopySession;
        const donor = state.donor orelse return error.UnknownCopySession;
        if (self == donor) return error.CopyIntoSameDocument;
        donor.managed_token = donor_token;
        defer donor.managed_token = 0;
        const key = suspendKey(session, reference, true, donor, donor_token);
        if (self.takeSuspendedCopy(key, checked)) |taken| {
            var kept = taken;
            defer kept.deinit(self.allocator);
            var copier = try self.contextCopier(state, donor, true);
            defer copier.batch.graph.max_id = @max(copier.batch.graph.max_id, self.context_max_id);
            try copier.copyPending(kept.pending.items);
            try writePageCopy(allocator, output, state, kept.found.items);
            return .copied;
        }
        var copier = try self.contextCopier(state, donor, checked);
        // A suspended copy's numbers are not the batch's yet.
        defer if (self.suspended_copy == null) {
            copier.batch.graph.max_id = @max(copier.batch.graph.max_id, self.context_max_id);
        };
        if (donor_token != 0) copier.suspend_as = key;
        var found: std.ArrayList(parser.Ref) = .empty;
        defer found.deinit(self.allocator);
        const status: PageCopyStatus = switch (try copier.copyPage(reference, self.allocator, &found)) {
            .copied => |references| {
                try writePageCopy(allocator, output, state, references);
                return .copied;
            },
            .lent => .lent,
            .unsupported => .unsupported,
        };
        try output.appendSlice(allocator, &.{ @intFromEnum(status), 0, 0, 0 });
        return status;
    }

    /// copyContextPage's output for a copied page: see there.
    fn writePageCopy(allocator: Allocator, output: *std.ArrayList(u8), state: *ContextCopy, references: []const parser.Ref) !void {
        try output.ensureTotalCapacity(allocator, 8 + references.len * 12);
        output.appendSliceAssumeCapacity(&.{ 0, 0, 0, 0 });
        appendU32(output, @intCast(references.len));
        for (references) |source| {
            appendU32(output, source.id);
            appendU32(output, source.generation);
            appendU32(output, state.references.get(source).?.id);
        }
    }

    fn appendU32(output: *std.ArrayList(u8), number: u32) void {
        var bytes: [4]u8 = undefined;
        unaligned.store(u32, &bytes, number);
        output.appendSliceAssumeCapacity(&bytes);
    }

    /// An object as the document's JS context lends it, packed as
    /// packContextNodes (src/lib.zig) packs it, written straight from the
    /// object: the stored object when it is plain, else (pages, the catalog
    /// and other managed structures) the object in the graph as it would be
    /// saved now, after dropping a stale graph view; then the status byte is
    /// 3, or 1 when the graph lacks it.
    pub fn packLentObject(self: *Document, allocator: Allocator, reference: parser.Ref, stale: bool) ![]u8 {
        var output: std.ArrayList(u8) = .empty;
        errdefer output.deinit(allocator);
        try self.packLentObjectInto(allocator, &output, reference, stale);
        return output.toOwnedSlice(allocator);
    }

    /// packLentObject into `output` (cleared first).
    pub fn packLentObjectInto(self: *Document, allocator: Allocator, output: *std.ArrayList(u8), reference: parser.Ref, stale: bool) !void {
        try self.markLent(reference.id);
        output.clearRetainingCapacity();
        if (self.contextEntry(reference.id)) |entry| {
            if (entry.generation == reference.generation and !self.managedReference(reference) and !ContextCopier.hasStructure(entry.value, 0)) {
                try output.append(allocator, 0);
                return self.packValue(allocator, output, entry.value, 0);
            }
        }
        if (stale) self.dropGraphView();
        const view = try self.graphView();
        const entry = (try view.graph.get(reference.id)) orelse return output.append(allocator, 1);
        if (entry.generation != reference.generation) return output.append(allocator, 1);
        try output.append(allocator, 3);
        try self.packValue(allocator, output, entry.value, 0);
    }

    fn packValue(self: *const Document, allocator: Allocator, output: *std.ArrayList(u8), value: parser.Object, depth: usize) anyerror!void {
        if (depth >= 128) return error.ObjectNestingTooDeep;
        const Kind = ContextScalarKind;
        switch (value) {
            .null => (try packSpace(allocator, output, 1))[0] = @intFromEnum(Kind.Null),
            .boolean => |flag| (try packSpace(allocator, output, 2)).* = .{ @intFromEnum(Kind.Boolean), @intFromBool(flag) },
            .integer => |number| try packNumber(allocator, output, @floatFromInt(number)),
            .real => |number| try packNumber(allocator, output, number),
            .reference => |target| {
                const space = try packSpace(allocator, output, 9);
                space[0] = @intFromEnum(Kind.Reference);
                unaligned.store(u32, space[1..5], target.id);
                unaligned.store(u32, space[5..9], target.generation);
            },
            .name => |name| try packBytes(allocator, output, .Name, name),
            .string => |data| {
                if (stringFormat(self, @intFromPtr(data.ptr))) |format| return packBytes(allocator, output, if (format.literal) .Literal else .Hex, format.raw);
                try packCount(allocator, output, .Hex, data.len * 2);
                const digits = "0123456789ABCDEF";
                const start = output.items.len;
                try output.resize(allocator, start + data.len * 2);
                for (data, 0..) |byte, index| {
                    output.items[start + index * 2] = digits[byte >> 4];
                    output.items[start + index * 2 + 1] = digits[byte & 15];
                }
            },
            .array => |values| {
                try packCount(allocator, output, .Array, values.len);
                for (values) |item| try self.packValue(allocator, output, item, depth + 1);
            },
            .dictionary => |entries| {
                try packCount(allocator, output, .Dictionary, entries.len);
                for (entries) |entry| {
                    try packBytes(allocator, output, .Name, entry.key);
                    try self.packValue(allocator, output, entry.value, depth + 1);
                }
            },
            .stream => |stream| {
                try packBytes(allocator, output, .Stream, stream.data);
                try self.packValue(allocator, output, .{ .dictionary = stream.dictionary }, depth + 1);
            },
        }
    }

    /// `length` more bytes at the end of `output`, to be written: one
    /// capacity check per packed value (small builds call each append).
    fn packSpace(allocator: Allocator, output: *std.ArrayList(u8), comptime length: usize) !*[length]u8 {
        try output.ensureUnusedCapacity(allocator, length);
        const start = output.items.len;
        output.items.len += length;
        return output.items[start..][0..length];
    }

    fn packCount(allocator: Allocator, output: *std.ArrayList(u8), kind: ContextScalarKind, count: usize) !void {
        const space = try packSpace(allocator, output, 5);
        space[0] = @intFromEnum(kind);
        unaligned.store(u32, space[1..5], @intCast(count));
    }

    fn packNumber(allocator: Allocator, output: *std.ArrayList(u8), number: f64) !void {
        const space = try packSpace(allocator, output, 9);
        space[0] = @intFromEnum(ContextScalarKind.Number);
        unaligned.store(u64, space[1..9], @bitCast(number));
    }

    fn packBytes(allocator: Allocator, output: *std.ArrayList(u8), kind: ContextScalarKind, bytes: []const u8) !void {
        try output.ensureUnusedCapacity(allocator, 5 + bytes.len);
        const start = output.items.len;
        output.items.len += 5 + bytes.len;
        const space = output.items[start..];
        space[0] = @intFromEnum(kind);
        unaligned.store(u32, space[1..5], @intCast(bytes.len));
        @memcpy(space[5..], bytes);
    }

    /// Names the document session `session` copies from, for
    /// copyContextObjectFrom. The caller keeps `donor` alive while it uses
    /// the session.
    pub fn setContextCopySource(self: *Document, session: u32, donor: *Document) !void {
        if (self == donor) return error.CopyIntoSameDocument;
        const slot = try self.context_copies.getOrPut(self.allocator, session);
        if (!slot.found_existing) slot.value_ptr.* = .{};
        slot.value_ptr.donor = donor;
    }

    /// copyContextObject from the session's document (setContextCopySource).
    pub fn copyContextObjectFrom(self: *Document, session: u32, reference: parser.Ref, checked: bool, donor_token: u64) !?parser.Ref {
        const state = self.context_copies.getPtr(session) orelse return error.UnknownCopySession;
        return self.copyContextObject(session, state.donor orelse return error.UnknownCopySession, reference, checked, donor_token);
    }

    pub fn markLent(self: *Document, id: u32) !void {
        try self.lent_ids.put(self.allocator, id, {});
    }

    pub fn syncContextObjects(self: *Document, edits: []const object_bridge.Edit) !void {
        if (edits.len == 0) return;
        // The batch holds only the edited objects: a copy of the whole graph
        // per call would make many small edits quadratic.
        const current = &(try self.refreshSnapshotCache()).graph;
        const batch = try self.newImportBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        try object_bridge.apply(&batch.graph, &batch.removed, current, edits);
        for (edits) |edit| {
            if (edit.reference.id >= graph_synthetic_base) return error.InvalidObjectNumber;
            if (edit.data == null) continue;
            const entry = batch.graph.entries.getPtr(edit.reference.id) orelse continue;
            if (!hasSyntheticReference(entry.value, 0)) continue;
            try self.commitAnnotationTransforms();
            var materializer = try self.startMaterializer();
            errdefer materializer.abort();
            entry.value = try materializer.value(entry.value, 0);
            try materializer.finish();
        }
        try self.imports.append(self.allocator, batch);
    }

    pub fn freezeEmbedded(self: *Document, selected: ?u32) !void {
        if (selected) |id| if (id >= self.embedded.items.len) {
            return error.InvalidEmbeddedPage;
        };
        var pending = false;
        for (self.embedded.items, 0..) |definition, index| {
            if (definition.frozen == null and (selected == null or selected.? == index)) pending = true;
        }
        if (!pending) return;
        var arena = @import("arena.zig").Arena.init(self.allocator);
        defer arena.deinit();
        const temporary = arena.allocator();
        var snapshot = try self.buildSnapshotSelected(temporary, selected);
        const bytes = try snapshot.graph.save(temporary);
        const source = try parser.Source.load(temporary, bytes);
        defer source.deinit(temporary);
        const batch = try self.newImportBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        var copier = Copier{ .source = source, .destination = &batch.graph };
        for (self.embedded.items) |definition| try copier.references.put(batch.arena.allocator(), definition.reference, definition.reference);
        const frozen = try temporary.alloc(?parser.Object, self.embedded.items.len);
        @memset(frozen, null);
        for (self.embedded.items, 0..) |definition, index| {
            if (definition.frozen == null and (selected == null or selected.? == index)) frozen[index] = try copier.copy(try source.dereference(snapshot.forms[index]), 0);
        }
        try self.imports.append(self.allocator, batch);
        for (self.embedded.items, frozen) |*definition, value| if (value) |object| {
            definition.frozen = object;
        };
    }

    pub fn setSize(self: *Document, id: u32, width: f64, height: f64) !void {
        const page = try self.findPage(id);
        try validBox(.{ .x = page.origin[0], .y = page.origin[1], .width = width, .height = height });
        resizePage(page, width, height);
    }

    fn resizePage(page: *Page, width: f64, height: f64) void {
        const previous = mediaBox(page);
        for (&page.boxes) |*optional| {
            if (optional.*) |box| if (std.meta.eql(box, previous)) {
                optional.* = .{ .x = box.x, .y = box.y, .width = width, .height = height };
            };
        }
        page.size = .{ .width = width, .height = height };
    }

    fn mediaBox(page: *const Page) Box {
        return .{ .x = page.origin[0], .y = page.origin[1], .width = page.size.width, .height = page.size.height };
    }

    pub fn getBox(self: *Document, id: u32, kind: u32) !Box {
        const page = try self.findPage(id);
        if (kind > 4) return error.InvalidBoxType;
        if (kind == 0) return mediaBox(page);
        return page.boxes[kind - 1] orelse page.boxes[0] orelse mediaBox(page);
    }

    pub fn setBox(self: *Document, id: u32, kind: u32, box: Box) !void {
        if (kind > 4) return error.InvalidBoxType;
        try validBox(box);
        const page = try self.findPage(id);
        if (kind == 0) {
            page.origin = .{ box.x, box.y };
            page.size = .{ .width = box.width, .height = box.height };
        } else page.boxes[kind - 1] = box;
    }

    pub fn resetPosition(self: *Document, id: u32) !void {
        const page = try self.findPage(id);
        try page.boundaries.append(self.allocator, page.contents.items.len);
    }

    pub fn transformContent(self: *Document, id: u32, horizontal: f64, vertical: f64, translate: bool) !void {
        try validNumbers(&.{ horizontal, vertical });
        const page = try self.findPage(id);
        try page.transforms.append(self.allocator, .{
            .segment = page.boundaries.items.len,
            .matrix = if (translate) .{ 1, 0, 0, 1, horizontal, vertical } else .{ horizontal, 0, 0, vertical, 0, 0 },
        });
    }

    fn baseSnapshot(self: *const Document, allocator: Allocator) !parser.Snapshot {
        // The cache is an internal memo; documents are never placed in
        // read-only memory, so updating it from const readers is sound.
        const mutable = @constCast(self);
        var snapshot = if (self.snapshot_cache == null and !self.snapshot_wanted) direct: {
            // The memo pays for itself from the second request on: the
            // first builds its graph straight into `allocator`.
            mutable.snapshot_wanted = true;
            var graph = if (self.source) |source| try source.snapshot(allocator) else parser.Snapshot{ .allocator = allocator, .trailer = .{ .dictionary = &.{} } };
            try applyImportBatches(&graph, allocator, self.imports.items);
            break :direct graph;
        } else try (try mutable.refreshSnapshotCache()).graph.clone(allocator);
        snapshot.max_id = @max(snapshot.max_id, self.context_max_id, self.synthetic_base);
        snapshot.string_formats.context = self;
        snapshot.string_formats.lookup = stringFormat;
        return snapshot;
    }

    fn stringFormat(context: *const anyopaque, key: usize) ?parser.objects.StringFormat {
        const self: *const Document = @ptrCast(@alignCast(context));
        var index = self.imports.items.len;
        while (index > 0) {
            index -= 1;
            if (self.imports.items[index].graph.string_formats.own.get(key)) |format| return format;
        }
        if (self.source) |source| return source.string_formats.own.get(key);
        return null;
    }

    pub fn findPageForAnnotationReference(self: *const Document, reference: ?parser.Ref) !?u32 {
        if (self.pages.items.len == 0) return null;
        var arena = @import("arena.zig").Arena.init(self.allocator);
        defer arena.deinit();
        var snapshot = try self.baseSnapshot(arena.allocator());
        for (self.pages.items) |page| {
            const raw = page.form_annots orelse if (page.original) |original| original.get("Annots") orelse continue else continue;
            const annotation_list = snapshot.dereference(raw) catch |failure| {
                if (failure == error.MissingPdfObject) continue;
                return failure;
            };
            if (annotation_list == .null) continue;
            if (annotation_list != .array) return error.InvalidPageAnnotations;
            if (reference) |selected| for (annotation_list.array) |annotation| {
                if (annotation == .reference and std.meta.eql(annotation.reference, selected)) return page.id;
            };
        }
        return null;
    }

    pub fn formFields(self: *const Document, allocator: Allocator) ![]forms.Field {
        var arena = @import("arena.zig").Arena.init(self.allocator);
        defer arena.deinit();
        var snapshot = try self.baseSnapshot(arena.allocator());
        return forms.list(&snapshot, allocator, decodeText);
    }

    /// Whether a field listed by formFields has `needs_appearance` set.
    pub fn formNeedsAppearance(self: *const Document) !bool {
        var arena = @import("arena.zig").Arena.init(self.allocator);
        defer arena.deinit();
        var snapshot = try self.baseSnapshot(arena.allocator());
        return forms.anyNeedsAppearance(&snapshot);
    }

    /// One field's listing entry (see formFields).
    pub fn formFieldInfo(self: *const Document, reference: parser.Ref, allocator: Allocator) !?forms.Field {
        var arena = @import("arena.zig").Arena.init(self.allocator);
        defer arena.deinit();
        var snapshot = try self.baseSnapshot(arena.allocator());
        return forms.single(&snapshot, reference, allocator, decodeText);
    }

    pub fn formHasXFA(self: *const Document) !bool {
        var arena = @import("arena.zig").Arena.init(self.allocator);
        defer arena.deinit();
        var snapshot = try self.baseSnapshot(arena.allocator());
        return (try forms.acroForm(&snapshot)).get("XFA") != null;
    }

    pub fn editForm(self: *Document, edit: forms.Edit) !void {
        const batch = try self.newFormBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        try forms.apply(&batch.graph, edit, decodeText);
        try self.imports.append(self.allocator, batch);
    }

    fn newFormBatch(self: *Document) !*ImportBatch {
        const batch = try self.newImportBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        // A layer over the merged graph: the batch keeps only what the
        // change writes (a copy of the graph per change made bulk form and
        // metadata edits quadratic).
        const current = &(try self.refreshSnapshotCache()).graph;
        batch.graph = parser.Snapshot.layer(current, batch.arena.allocator());
        batch.graph.max_id = @max(current.max_id, self.context_max_id, self.synthetic_base, batch.graph.max_id);
        return batch;
    }

    pub fn createFormField(self: *Document, kind: forms.Kind, name: []const u8) !parser.Ref {
        const batch = try self.newFormBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        const reference = try forms.create(&batch.graph, kind, name, decodeText);
        try self.imports.append(self.allocator, batch);
        return reference;
    }

    pub fn removeFormField(self: *Document, field_ref: parser.Ref) !void {
        try self.changeFormLifecycle(field_ref);
    }

    pub fn flattenForm(self: *Document) !void {
        try self.changeFormLifecycle(null);
    }

    fn widgetPage(self: *Document, snapshot: *parser.Snapshot, overrides: *const std.AutoHashMapUnmanaged(u32, parser.Object), raw: parser.Object) !*Page {
        const widget = try snapshot.dereference(raw);
        const owner = widget.get("P") orelse parser.Object.null;
        if (owner == .reference) for (self.pages.items) |page| {
            if (page.reference) |reference| if (std.meta.eql(reference, owner.reference)) return page;
        };
        if (raw != .reference) return error.InvalidWidgetReference;
        for (self.pages.items) |page| {
            const annots = overrides.get(page.id) orelse page.form_annots orelse if (page.original) |original| original.get("Annots") orelse continue else continue;
            const values = try snapshot.dereference(annots);
            if (values != .array) return error.InvalidPageAnnotations;
            for (values.array) |value| if (value == .reference and std.meta.eql(value.reference, raw.reference)) return page;
        }
        return error.WidgetPageNotFound;
    }

    fn changeFormLifecycle(self: *Document, selected: ?parser.Ref) !void {
        const batch = try self.newFormBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        const snapshot = &batch.graph;
        const allocator = snapshot.allocator;
        // One field: found without listing them all.
        const fields = if (selected) |reference| one: {
            const field = try forms.listed(snapshot, reference, allocator, decodeText) orelse return error.UnknownFormField;
            break :one try allocator.dupe(forms.Field, &.{field});
        } else try forms.list(snapshot, allocator, decodeText);
        var overrides = try self.stageWidgetAnnotations(snapshot);
        const Plan = struct { page: *Page, xobjects: parser.Object, contents: std.ArrayList(u8) = .empty, next: usize = 0 };
        var plans: std.AutoHashMapUnmanaged(u32, Plan) = .empty;
        var removed: std.AutoHashMapUnmanaged(parser.Ref, void) = .empty;
        for (fields) |field| {
            if (selected) |reference| if (!std.meta.eql(field.reference, reference)) {
                continue;
            };
            const children = try forms.widgets(snapshot, .{ .reference = field.reference });
            for (children) |widget| {
                const appearance = try forms.appearanceReference(snapshot, field.reference, widget);
                const page = try self.widgetPage(snapshot, &overrides, widget);
                if (selected == null) {
                    const entry = try plans.getOrPut(allocator, page.id);
                    if (!entry.found_existing) {
                        var xobjects = page.form_xobjects orelse blk: {
                            const original = page.original orelse parser.Object.null;
                            const resources = try forms.resolveKey(snapshot, original, "Resources");
                            break :blk try forms.resolveKey(snapshot, resources, "XObject");
                        };
                        if (xobjects == .null) xobjects = .{ .dictionary = &.{} };
                        if (xobjects != .dictionary) return error.InvalidPageResources;
                        entry.value_ptr.* = .{ .page = page, .xobjects = xobjects };
                    }
                    const plan = entry.value_ptr;
                    var name: []const u8 = undefined;
                    while (true) {
                        name = try std.fmt.allocPrint(allocator, "FlatWidget{d}", .{plan.next});
                        plan.next += 1;
                        if (plan.xobjects.get(name) == null) break;
                    }
                    plan.xobjects = try parser.put(allocator, plan.xobjects, name, appearance);
                    const dictionary = try snapshot.dereference(widget);
                    const rect = try forms.resolveKey(snapshot, dictionary, "Rect");
                    if (rect != .array or rect.array.len != 4) return error.InvalidWidgetRectangle;
                    var coordinates: [4]f64 = undefined;
                    for (rect.array, &coordinates) |value, *number| number.* = try (try snapshot.dereference(value)).number();
                    try graphics.finite(&coordinates);
                    const fragment = try std.fmt.allocPrint(allocator, "\nq\n1 0 0 1 {d} {d} cm\n/FlatWidget{d} Do\nQ\n", .{ coordinates[0], coordinates[1], plan.next - 1 });
                    try plan.contents.appendSlice(allocator, fragment);
                }
                if (widget == .reference) try removed.put(allocator, widget.reference, {});
            }
            try forms.removeFromTree(snapshot, field.reference);
            try removed.put(allocator, field.reference, {});
        }
        for (self.registry.items) |page| {
            const raw = overrides.get(page.id) orelse page.form_annots orelse if (page.original) |original| original.get("Annots") orelse continue else continue;
            const annots = try snapshot.dereference(raw);
            if (annots != .array) return error.InvalidPageAnnotations;
            var kept: std.ArrayList(parser.Object) = .empty;
            for (annots.array) |value| {
                if (value == .reference and removed.contains(value.reference)) continue;
                try kept.append(allocator, value);
            }
            if (kept.items.len == annots.array.len) continue;
            const changed = parser.Object{ .array = try kept.toOwnedSlice(allocator) };
            if (raw == .reference) {
                try snapshot.replace(raw.reference, changed);
                try overrides.put(allocator, page.id, raw);
            } else try overrides.put(allocator, page.id, changed);
        }
        var deleted = removed.keyIterator();
        while (deleted.next()) |reference| {
            try batch.removed.put(allocator, reference.id, {});
            try snapshot.remove(reference.id);
        }
        var iterator = plans.valueIterator();
        while (iterator.next()) |plan| try plan.page.contents.ensureUnusedCapacity(self.contentAllocator(), plan.contents.items.len);
        try self.commitWidgetBatch(batch, &overrides);
        iterator = plans.valueIterator();
        while (iterator.next()) |plan| {
            plan.page.contents.appendSliceAssumeCapacity(plan.contents.items);
            plan.page.form_xobjects = plan.xobjects;
        }
    }

    fn stageWidgetAnnotations(self: *Document, snapshot: *parser.Snapshot) !std.AutoHashMapUnmanaged(u32, parser.Object) {
        var overrides: std.AutoHashMapUnmanaged(u32, parser.Object) = .empty;
        for (self.annotation_transforms.items) |event| try self.applyAnnotationTransform(snapshot, &overrides, event);
        return overrides;
    }

    fn commitWidgetBatch(self: *Document, batch: *ImportBatch, overrides: *const std.AutoHashMapUnmanaged(u32, parser.Object)) !void {
        try self.imports.append(self.allocator, batch);
        for (self.registry.items) |page| if (overrides.get(page.id)) |annots| {
            page.form_annots = annots;
        };
        self.annotation_transforms.clearRetainingCapacity();
    }

    pub fn addCheckBoxWidget(self: *Document, field_ref: parser.Ref, page_id: u32, options: checkbox_appearance.Options) !void {
        try self.addFieldWidget(field_ref, page_id, options, .checkbox);
    }

    pub fn addRadioWidget(self: *Document, field_ref: parser.Ref, page_id: u32, options: checkbox_appearance.Options, option: []const u8) !void {
        try self.addFieldWidget(field_ref, page_id, options, .{ .radio = option });
    }

    pub fn addPushButtonWidget(self: *Document, field_ref: parser.Ref, page_id: u32, options: checkbox_appearance.Options, layouts: text_appearance.ButtonLayout) !void {
        try self.addFieldWidget(field_ref, page_id, options, .{ .push = layouts });
    }

    pub fn buttonCaptions(self: *Document, field_ref: parser.Ref, allocator: Allocator) ![]text_appearance.Captions {
        var arena = @import("arena.zig").Arena.init(self.allocator);
        defer arena.deinit();
        var snapshot = try self.baseSnapshot(arena.allocator());
        if (try forms.kindOf(&snapshot, field_ref) != .Button) return error.UnexpectedFieldType;
        const children = try forms.widgets(&snapshot, .{ .reference = field_ref });
        const output = try allocator.alloc(text_appearance.Captions, children.len);
        for (children, output) |raw, *target| {
            const dictionary = try snapshot.dereference(raw);
            const characteristics = try forms.resolveKey(&snapshot, dictionary, "MK");
            const normal = try forms.resolveKey(&snapshot, characteristics, "CA");
            const down = try forms.resolveKey(&snapshot, characteristics, "AC");
            if ((normal != .null and normal != .string) or (down != .null and down != .string)) return error.InvalidButtonCaption;
            target.normal = if (normal == .string) try decodeText(allocator, normal.string) else "";
            target.down = if (down == .string) try decodeText(allocator, down.string) else target.normal;
        }
        return output;
    }

    fn textFontReference(self: *Document, snapshot: *parser.Snapshot, id: u32) !parser.Object {
        if (id < fonts.len) {
            if (self.standard_references[id]) |reference| return .{ .reference = reference };
            return snapshot.add(try standardFontObject(snapshot.allocator, id, fonts[id]));
        }
        if (id >= alias_start) {
            if (id - alias_start >= self.aliases.items.len) return error.InvalidFont;
            const alias = self.aliases.items[id - alias_start];
            return .{ .reference = alias.reference };
        }
        return .{ .reference = (try self.customFont(id)).reference orelse return error.InvalidCustomFont };
    }

    pub fn newTextWidgetInfo(self: *Document, field_ref: parser.Ref, options: checkbox_appearance.Options) !text_appearance.Info {
        var arena = @import("arena.zig").Arena.init(self.allocator);
        defer arena.deinit();
        var snapshot = try self.baseSnapshot(arena.allocator());
        if (!forms.isTextual(try forms.kindOf(&snapshot, field_ref))) return error.UnexpectedFieldType;
        const widget = try checkbox_appearance.create(&snapshot, field_ref, .{ .id = 0 }, options, decodeText);
        return text_appearance.info(&snapshot, field_ref, widget, decodeText);
    }

    pub fn textWidgetInfos(self: *Document, field_ref: parser.Ref, allocator: Allocator) ![]text_appearance.Info {
        var arena = @import("arena.zig").Arena.init(self.allocator);
        defer arena.deinit();
        var snapshot = try self.baseSnapshot(arena.allocator());
        if (!forms.isTextual(try forms.kindOf(&snapshot, field_ref))) return error.UnexpectedFieldType;
        _ = try self.stageWidgetAnnotations(&snapshot);
        const children = try forms.widgets(&snapshot, .{ .reference = field_ref });
        const output = try allocator.alloc(text_appearance.Info, children.len);
        errdefer allocator.free(output);
        for (children, output) |raw, *target| target.* = try text_appearance.info(&snapshot, field_ref, raw, decodeText);
        return output;
    }

    pub fn addTextWidget(self: *Document, field_ref: parser.Ref, page_id: u32, options: checkbox_appearance.Options, layout: text_appearance.Layout) !void {
        try self.addFieldWidget(field_ref, page_id, options, .{ .text = layout });
    }

    fn addFieldWidget(self: *Document, field_ref: parser.Ref, page_id: u32, options: checkbox_appearance.Options, appearance: WidgetAppearance) !void {
        const page = try self.findPage(page_id);
        const batch = try self.newFormBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        const snapshot = &batch.graph;
        const allocator = batch.arena.allocator();
        const kind = try forms.kindOf(snapshot, field_ref);
        const valid = switch (appearance) {
            .checkbox => kind == .CheckBox,
            .radio => kind == .RadioGroup,
            .text => forms.isTextual(kind) and kind != .Button,
            .push => kind == .Button,
        };
        if (!valid) return error.UnexpectedFieldType;
        var overrides = try self.stageWidgetAnnotations(snapshot);
        const page_ref = page.reference orelse (try snapshot.add(.{ .dictionary = &.{} })).reference;
        const radio_on = if (appearance == .radio) try forms.addRadioOption(snapshot, field_ref, appearance.radio, decodeText) else null;
        var widget = try checkbox_appearance.create(snapshot, field_ref, page_ref, options, decodeText);
        if (appearance == .text or appearance == .push) widget = try parser.omit(allocator, widget, &.{"AS"});
        const widget_ref = try snapshot.add(widget);
        const changed_widget = switch (appearance) {
            .text => |text| blk: {
                const dimensions = try text_appearance.info(snapshot, field_ref, widget_ref, decodeText);
                break :blk try text_appearance.update(snapshot, self.allocator, field_ref, widget_ref, text, try self.textFontReference(snapshot, text.font), dimensions.padding, decodeText);
            },
            .push => |layouts| try text_appearance.updatePushButton(snapshot, self.allocator, field_ref, widget_ref, layouts, try self.textFontReference(snapshot, layouts.normal.font), decodeText),
            .radio => try checkbox_appearance.updateRadio(snapshot, self.allocator, field_ref, widget_ref, radio_on.?, decodeText),
            .checkbox => try checkbox_appearance.update(snapshot, self.allocator, field_ref, widget_ref, "Yes", decodeText),
        };
        try snapshot.replace(widget_ref.reference, changed_widget);
        var field = try snapshot.dereference(.{ .reference = field_ref });
        const old_children = try forms.resolveKey(snapshot, field, "Kids");
        if (old_children != .null and old_children != .array) return error.InvalidFieldKids;
        var children: []const parser.Object = if (old_children == .array) old_children.array else &.{};
        if (old_children == .null) {
            var separated = try parser.omit(allocator, field, &.{ "FT", "Ff", "T", "TU", "TM", "V", "DV", "Kids", "MaxLen", "Q", "DA", "Opt", "I", "TI" });
            separated = try parser.put(allocator, separated, "Parent", .{ .reference = field_ref });
            const separated_ref = try snapshot.add(separated);
            children = try allocator.dupe(parser.Object, &.{separated_ref});
            field = try parser.omit(allocator, field, &.{ "Type", "Subtype", "Rect", "AP", "AS", "MK", "BS", "F", "P", "Border" });
            for (self.registry.items) |owner| {
                const old_annots = overrides.get(owner.id) orelse owner.form_annots orelse if (owner.original) |original| original.get("Annots") orelse continue else continue;
                const values = try snapshot.dereference(old_annots);
                if (values != .array) return error.InvalidPageAnnotations;
                const copied = try allocator.dupe(parser.Object, values.array);
                var changed = false;
                for (copied) |*value| {
                    if (value.* == .reference and std.meta.eql(value.reference, field_ref)) {
                        value.* = separated_ref;
                        changed = true;
                    }
                }
                if (changed) try overrides.put(allocator, owner.id, .{ .array = copied });
            }
        }
        const new_children = try allocator.alloc(parser.Object, children.len + 1);
        @memcpy(new_children[0..children.len], children);
        new_children[children.len] = widget_ref;
        field = try parser.put(allocator, field, "Kids", .{ .array = new_children });
        try snapshot.replace(field_ref, field);
        const current = overrides.get(page.id) orelse page.form_annots orelse if (page.original) |original| original.get("Annots") orelse .null else .null;
        const resolved = try snapshot.dereference(current);
        if (resolved != .null and resolved != .array) return error.InvalidPageAnnotations;
        const annots: []const parser.Object = if (resolved == .array) resolved.array else &.{};
        const updated = try allocator.alloc(parser.Object, annots.len + 1);
        @memcpy(updated[0..annots.len], annots);
        updated[annots.len] = widget_ref;
        try overrides.put(allocator, page.id, .{ .array = updated });
        try self.commitWidgetBatch(batch, &overrides);
        page.reference = page_ref;
    }

    pub fn updateCheckBoxAppearances(self: *Document, field_ref: parser.Ref) !void {
        try self.updateButtonAppearances(field_ref, false);
    }

    pub fn updateRadioAppearances(self: *Document, field_ref: parser.Ref) !void {
        try self.updateButtonAppearances(field_ref, true);
    }

    fn updateButtonAppearances(self: *Document, field_ref: parser.Ref, radio: bool) !void {
        const batch = try self.newFormBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        const snapshot = &batch.graph;
        if (try forms.kindOf(snapshot, field_ref) != (if (radio) forms.Kind.RadioGroup else forms.Kind.CheckBox)) return error.UnexpectedFieldType;
        var overrides = try self.stageWidgetAnnotations(snapshot);
        const children = try forms.widgets(snapshot, .{ .reference = field_ref });
        const updated = try snapshot.allocator.dupe(parser.Object, children);
        for (children, updated) |raw, *target| {
            const on = (try forms.onValue(snapshot, raw)) orelse if (radio) continue else "Yes";
            const widget = if (radio) try checkbox_appearance.updateRadio(snapshot, self.allocator, field_ref, raw, on, decodeText) else try checkbox_appearance.update(snapshot, self.allocator, field_ref, raw, on, decodeText);
            if (raw == .reference) try snapshot.replace(raw.reference, widget) else target.* = widget;
        }
        var field = try snapshot.dereference(.{ .reference = field_ref });
        if (field.get("Kids") != null) {
            field = try parser.put(snapshot.allocator, field, "Kids", .{ .array = updated });
            try snapshot.replace(field_ref, field);
        }
        try self.commitWidgetBatch(batch, &overrides);
    }

    pub fn updateTextAppearances(self: *Document, field_ref: parser.Ref, layouts: []const text_appearance.Layout) !void {
        try self.updateTextualAppearances(field_ref, false, layouts);
    }

    /// PDFTextField.updateAppearances for ASCII text in a standard font:
    /// the widgets' layouts (text_layout.zig) and their appearances in one
    /// call. False, with nothing changed, where the JavaScript layout must
    /// run instead.
    pub fn updateStandardTextAppearances(self: *Document, field_ref: parser.Ref, font: text_layout.Font, text: []const u8, mode: text_layout.Mode, alignment: u32, max_length: ?u32) !bool {
        if (!text_layout.supported(text)) return false;
        var arena = @import("arena.zig").Arena.init(self.allocator);
        defer arena.deinit();
        const allocator = arena.allocator();
        const infos = try self.textWidgetInfos(field_ref, allocator);
        const layouts = try allocator.alloc(text_appearance.Layout, infos.len);
        var field_size: ?f64 = if (infos.len > 0) infos[0].field_font_size else null;
        for (infos, layouts) |info, *target| {
            const inset = info.border_width + info.padding;
            const bounds = text_layout.Bounds{ .x = inset, .y = inset, .width = info.width - 2 * inset, .height = info.height - 2 * inset };
            target.* = (try text_layout.layout(allocator, allocator, text, font, bounds, mode, alignment, info.widget_font_size orelse field_size, max_length)) orelse return false;
            if (!info.update_widget) field_size = target.font_size;
        }
        try self.updateTextAppearances(field_ref, layouts);
        return true;
    }

    pub fn setFieldImage(self: *Document, field_ref: parser.Ref, image_id: u32, alignment: i32) !void {
        if (image_id >= self.images.items.len) return error.InvalidImage;
        const batch = try self.newFormBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        const snapshot = &batch.graph;
        const kind = try forms.kindOf(snapshot, field_ref);
        if (kind != .Button and kind != .Text) return error.UnexpectedFieldType;
        var overrides = try self.stageWidgetAnnotations(snapshot);
        const children = try forms.widgets(snapshot, .{ .reference = field_ref });
        const updated = try snapshot.allocator.dupe(parser.Object, children);
        for (children, updated) |raw, *target| {
            const widget = try image_appearance.update(snapshot, self.allocator, raw, self.images.items[image_id], alignment);
            if (raw == .reference) try snapshot.replace(raw.reference, widget) else target.* = widget;
        }
        var field = try snapshot.dereference(.{ .reference = field_ref });
        if (field.get("Kids") != null) {
            field = try parser.put(snapshot.allocator, field, "Kids", .{ .array = updated });
            try snapshot.replace(field_ref, field);
        }
        try self.commitWidgetBatch(batch, &overrides);
    }

    pub fn updatePushButtonAppearances(self: *Document, field_ref: parser.Ref, layouts: []const text_appearance.ButtonLayout) !void {
        try self.updateTextualAppearances(field_ref, true, layouts);
    }

    fn updateTextualAppearances(self: *Document, field_ref: parser.Ref, comptime button: bool, layouts: if (button) []const text_appearance.ButtonLayout else []const text_appearance.Layout) !void {
        const batch = try self.newFormBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        const snapshot = &batch.graph;
        const kind = try forms.kindOf(snapshot, field_ref);
        if (if (button) kind != .Button else !forms.isTextual(kind) or kind == .Button) return error.UnexpectedFieldType;
        var overrides = try self.stageWidgetAnnotations(snapshot);
        const children = try forms.widgets(snapshot, .{ .reference = field_ref });
        if (children.len != layouts.len) return error.InvalidTextAppearance;
        const updated = try snapshot.allocator.dupe(parser.Object, children);
        for (children, updated, layouts) |raw, *target, layout| {
            const dimensions = try text_appearance.info(snapshot, field_ref, raw, decodeText);
            const widget = if (button) try text_appearance.updatePushButton(snapshot, self.allocator, field_ref, raw, layout, try self.textFontReference(snapshot, layout.normal.font), decodeText) else try text_appearance.update(snapshot, self.allocator, field_ref, raw, layout, try self.textFontReference(snapshot, layout.font), dimensions.padding, decodeText);
            if (raw == .reference) try snapshot.replace(raw.reference, widget) else target.* = widget;
        }
        var field = try snapshot.dereference(.{ .reference = field_ref });
        if (field.get("Kids") != null) {
            field = try parser.put(snapshot.allocator, field, "Kids", .{ .array = updated });
            try snapshot.replace(field_ref, field);
        }
        try self.commitWidgetBatch(batch, &overrides);
    }

    fn applyAnnotationTransform(self: *const Document, snapshot: *parser.Snapshot, overrides: *std.AutoHashMapUnmanaged(u32, parser.Object), event: AnnotationTransform) !void {
        var page: ?*Page = null;
        for (self.registry.items) |candidate| if (candidate.id == event.page) {
            page = candidate;
            break;
        };
        const selected = page orelse return error.InvalidPageHandle;
        const raw = overrides.get(event.page) orelse selected.form_annots orelse if (selected.original) |original| original.get("Annots") orelse return else return;
        const transformed = try annotations.scale(snapshot, raw, event.horizontal, event.vertical);
        try overrides.put(snapshot.allocator, event.page, transformed);
    }

    fn validateAnnotationTransform(self: *const Document, event: AnnotationTransform) !void {
        var arena = @import("arena.zig").Arena.init(self.allocator);
        defer arena.deinit();
        var snapshot = try self.baseSnapshot(arena.allocator());
        var overrides: std.AutoHashMapUnmanaged(u32, parser.Object) = .empty;
        for (self.annotation_transforms.items) |previous| try self.applyAnnotationTransform(&snapshot, &overrides, previous);
        try self.applyAnnotationTransform(&snapshot, &overrides, event);
    }

    pub fn scaleAnnotations(self: *Document, id: u32, horizontal: f64, vertical: f64) !void {
        _ = try self.findPage(id);
        try validNumbers(&.{ horizontal, vertical });
        const event = AnnotationTransform{ .page = id, .horizontal = horizontal, .vertical = vertical };
        try self.validateAnnotationTransform(event);
        try self.annotation_transforms.append(self.allocator, event);
    }

    pub fn scalePage(self: *Document, id: u32, horizontal: f64, vertical: f64) !void {
        const page = try self.findPage(id);
        try validNumbers(&.{ horizontal, vertical });
        const width = page.size.width * horizontal;
        const height = page.size.height * vertical;
        try validBox(.{ .x = page.origin[0], .y = page.origin[1], .width = width, .height = height });
        const event = AnnotationTransform{ .page = id, .horizontal = horizontal, .vertical = vertical };
        try self.validateAnnotationTransform(event);
        try self.annotation_transforms.ensureUnusedCapacity(self.allocator, 1);
        try page.transforms.ensureUnusedCapacity(self.allocator, 1);
        resizePage(page, width, height);
        page.transforms.appendAssumeCapacity(.{ .segment = page.boundaries.items.len, .matrix = .{ horizontal, 0, 0, vertical, 0, 0 } });
        self.annotation_transforms.appendAssumeCapacity(event);
    }

    pub fn setRotation(self: *Document, id: u32, angle: i32) !void {
        if (@mod(angle, 90) != 0) return error.InvalidRotation;
        const page = try self.findPage(id);
        page.rotation = angle;
        page.own_rotation = true;
    }

    pub fn getRotation(self: *Document, id: u32) !i32 {
        return (try self.findPage(id)).rotation;
    }

    pub fn setMetadata(self: *Document, field: u32, value: []const u8) !void {
        const batch = try self.newFormBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        metadata.set(&batch.graph, field, value) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
        try self.imports.append(self.allocator, batch);
    }

    /// pdf-lib's metadata update on create and load, in one batch: the
    /// producer and modification date, and the creator and creation date
    /// where absent.
    pub fn updateInfo(self: *Document, producer: []const u8, date: []const u8) !void {
        const batch = try self.newFormBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        const graph = &batch.graph;
        const scratch = batch.arena.allocator();
        updateFields(graph, scratch, producer, date) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
        try self.imports.append(self.allocator, batch);
    }

    fn updateFields(graph: *parser.Snapshot, scratch: Allocator, producer: []const u8, date: []const u8) !void {
        try metadata.set(graph, 5, producer);
        try metadata.set(graph, 7, date);
        if (try metadata.read(graph, scratch, 4, decodeText) == null) try metadata.set(graph, 4, producer);
        if (try metadata.read(graph, scratch, 6, decodeText) == null) try metadata.set(graph, 6, date);
    }

    pub fn appendExistingPage(self: *Document, id: u32) !void {
        const page = try self.findPage(id);
        try self.pages.append(self.allocator, page);
    }

    pub fn getMetadata(self: *Document, field: u32, allocator: Allocator) !?[]const u8 {
        if (field >= metadata.keys.len) return error.InvalidMetadataField;
        var arena = @import("arena.zig").Arena.init(self.allocator);
        defer arena.deinit();
        var snapshot = try self.baseSnapshot(arena.allocator());
        if ((try metadata.info(&snapshot)) == .dictionary) return metadata.read(&snapshot, allocator, field, decodeText);
        const batch = try self.newFormBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        _ = try metadata.ensureInfo(&batch.graph);
        try self.imports.append(self.allocator, batch);
        return null;
    }

    pub fn hasViewerPreferences(self: *Document) !bool {
        var arena = @import("arena.zig").Arena.init(self.allocator);
        defer arena.deinit();
        var snapshot = try self.baseSnapshot(arena.allocator());
        return try viewer_preferences.lookup(&snapshot) != .null;
    }

    pub fn ensureViewerPreferences(self: *Document) !void {
        if (try self.hasViewerPreferences()) return;
        const batch = try self.newFormBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        try viewer_preferences.ensure(&batch.graph);
        try self.imports.append(self.allocator, batch);
    }

    pub fn getViewerPreference(self: *Document, allocator: Allocator, field: u32) !viewer_preferences.Value {
        var arena = @import("arena.zig").Arena.init(self.allocator);
        defer arena.deinit();
        var snapshot = try self.baseSnapshot(arena.allocator());
        return viewer_preferences.read(&snapshot, allocator, field);
    }

    pub fn setViewerPreference(self: *Document, field: u32, value: viewer_preferences.Value) !void {
        const batch = try self.newFormBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        try viewer_preferences.set(&batch.graph, field, value);
        try self.imports.append(self.allocator, batch);
    }

    pub fn setLanguage(self: *Document, value: []const u8) !void {
        const batch = try self.newFormBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        try metadata.language(&batch.graph, value);
        try self.imports.append(self.allocator, batch);
    }

    pub fn displayDocumentTitle(self: *Document) !void {
        const batch = try self.newFormBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        try metadata.displayTitle(&batch.graph);
        try self.imports.append(self.allocator, batch);
    }

    pub fn attachFile(self: *Document, bytes: []const u8, name: []const u8, legacy: []const u8, options: document_assets.FileOptions) !void {
        const batch = try self.newFormBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        try document_assets.file(&batch.graph, self.allocator, bytes, name, legacy, options);
        try self.imports.append(self.allocator, batch);
    }

    pub fn addDocumentJavaScript(self: *Document, name: []const u8, script: []const u8) !void {
        const batch = try self.newFormBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        try document_assets.javaScript(&batch.graph, name, script);
        try self.imports.append(self.allocator, batch);
    }

    pub fn selectPageFont(self: *Document, id: u32, font: u32) !void {
        const page = try self.findPage(id);
        for (page.selected_fonts.items) |selected| if (selected == font) return;
        try page.selected_fonts.append(self.allocator, font);
    }

    pub fn drawText(self: *Document, id: u32, text: []const u8, options: TextOptions) !void {
        const page = try self.findPage(id);
        try validNumbers(&.{ options.x, options.y, options.size, options.line_height });
        const standard = if (options.font < fonts.len) options.font else if (options.font >= alias_start and options.font - alias_start < self.aliases.items.len) self.aliases.items[options.font - alias_start].standard else return error.InvalidTextOptions;
        try graphics.validateColor(options.color);
        const state = graphics.State{ .fill = options.opacity, .blend = options.blend_mode };
        try state.validate();
        const layout = try standard_fonts.layout(self.allocator, standard, text, options.size, options.max_width, options.word_breaks);
        defer layout.deinit(self.allocator);
        var drawing = self.startDrawing(page);
        defer drawing.end();
        const output = &drawing.output;
        const writer = &output.writer;
        // Two hex digits per character and a few bytes per line, after a
        // header of a few hundred bytes: grown once instead of by doubling.
        var encoded: usize = 512;
        for (layout.lines) |line| encoded += 2 * line.len + 8;
        try output.ensureUnusedCapacity(encoded);
        try beginDrawing(writer, page, state);
        try graphics.writeColor(options.color, writer, false);
        try writer.print("BT\n/{s}{d} {f} Tf\n{f} TL\n", .{ page.font_prefix, options.font, N(options.size), N(options.line_height) });
        try graphics.matrix(writer, options.x, options.y, options.rotate, options.x_skew, options.y_skew, true);
        var first = true;
        for (layout.lines) |line| {
            if (!first) try writer.writeAll("T*\n");
            first = false;
            try standard_fonts.writeEncoded(writer, standard, line);
            try writer.writeAll(" Tj\n");
        }
        try writer.writeAll("ET\nQ\n");
        try drawing.commit(self, state);
    }

    pub fn embedCustomFont(self: *Document, data: []const u8, info: custom_fonts.Info, glyphs: []const custom_fonts.Glyph) !u32 {
        if (self.custom.items.len >= alias_start - fonts.len) return error.TooManyFonts;
        const font = try custom_fonts.Font.create(self.allocator, data, info, glyphs);
        errdefer font.deinit(self.allocator);
        const batch = try self.newImportBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        font.reference = (try batch.graph.add(.null)).reference;
        try self.custom.ensureUnusedCapacity(self.allocator, 1);
        try self.imports.ensureUnusedCapacity(self.allocator, 1);
        self.imports.appendAssumeCapacity(batch);
        self.custom.appendAssumeCapacity(font);
        return @intCast(fonts.len + self.custom.items.len - 1);
    }

    pub fn embedStandardFont(self: *Document, standard: u32, name: []const u8) !u32 {
        if (standard >= fonts.len or name.len == 0 or name.len > 1024) return error.InvalidStandardFont;
        if (self.aliases.items.len >= std.math.maxInt(u32) - alias_start) return error.TooManyFonts;
        const owned = try self.allocator.dupe(u8, name);
        errdefer self.allocator.free(owned);
        try self.aliases.ensureUnusedCapacity(self.allocator, 1);
        const reference = try self.reserveReference();
        self.aliases.appendAssumeCapacity(.{ .standard = standard, .name = owned, .reference = reference });
        return alias_start + @as(u32, @intCast(self.aliases.items.len - 1));
    }

    pub fn customFont(self: *Document, id: u32) !*custom_fonts.Font {
        if (id < fonts.len or id - fonts.len >= self.custom.items.len) return error.InvalidCustomFont;
        return self.custom.items[id - fonts.len];
    }

    pub fn updateCustomFont(self: *Document, id: u32, data: []const u8, glyphs: []const custom_fonts.Glyph) !void {
        const previous = try self.customFont(id);
        const replacement = try custom_fonts.Font.create(self.allocator, data, previous.info, glyphs);
        replacement.reference = previous.reference;
        replacement.revision = previous.revision +% 1;
        self.custom.items[id - fonts.len] = replacement;
        previous.deinit(self.allocator);
    }

    pub fn drawGlyphLines(self: *Document, id: u32, lines: []const []const u32, options: TextOptions) !void {
        _ = try self.customFont(options.font);
        const page = try self.findPage(id);
        try self.validateTextOptions(id, options);
        const state = graphics.State{ .fill = options.opacity, .blend = options.blend_mode };
        var drawing = self.startDrawing(page);
        defer drawing.end();
        const output = &drawing.output;
        const writer = &output.writer;
        // Four hex digits per glyph and a few bytes per line, after a header
        // of a few hundred bytes: grown once instead of by doubling.
        var encoded: usize = 512;
        for (lines) |line| encoded += 4 * line.len + 8;
        try output.ensureUnusedCapacity(encoded);
        try beginDrawing(writer, page, state);
        try graphics.writeColor(options.color, writer, false);
        try writer.print("BT\n/{s}{d} {f} Tf\n{f} TL\n", .{ page.font_prefix, options.font, N(options.size), N(options.line_height) });
        try graphics.matrix(writer, options.x, options.y, options.rotate, options.x_skew, options.y_skew, true);
        for (lines, 0..) |line, index| {
            if (index != 0) try writer.writeAll("T*\n");
            try writer.writeByte('<');
            for (line) |glyph| {
                if (glyph > 65535) return error.InvalidCustomGlyph;
                try writer.print("{X:0>4}", .{glyph});
            }
            try writer.writeAll("> Tj\n");
        }
        try writer.writeAll("ET\nQ\n");
        try drawing.commit(self, state);
    }

    pub fn validateTextOptions(self: *Document, id: u32, options: TextOptions) !void {
        _ = try self.findPage(id);
        try validNumbers(&.{ options.x, options.y, options.size, options.line_height, options.rotate, options.x_skew, options.y_skew });
        try graphics.validateColor(options.color);
        try (graphics.State{ .fill = options.opacity, .blend = options.blend_mode }).validate();
    }

    pub fn drawRectangle(self: *Document, id: u32, options: RectangleOptions) !void {
        try self.drawShape(id, options, false);
    }

    pub fn drawEllipse(self: *Document, id: u32, options: RectangleOptions) !void {
        try self.drawShape(id, options, true);
    }

    pub fn drawSvgPath(self: *Document, id: u32, path: []const u8, options: RectangleOptions, scale: f64) !void {
        const page = try self.findPage(id);
        try validNumbers(&.{ options.border_width, scale });
        if (options.border_width < 0) return error.InvalidBorderWidth;
        const state = graphics.State{ .fill = options.opacity, .stroke = options.border_opacity, .blend = options.blend_mode };
        var drawing = self.startDrawing(page);
        defer drawing.end();
        const output = &drawing.output;
        const writer = &output.writer;
        try beginDrawing(writer, page, state);
        try graphics.matrix(writer, options.x, options.y, options.rotate, 0, 0, false);
        const actual_scale: f64 = if (scale == 0) 1 else scale;
        try writer.print("{f} 0 0 {f} 0 0 cm\n", .{ N(actual_scale), N(-actual_scale) });
        if (options.color) |color| try graphics.writeColor(color, writer, false);
        if (options.border_color) |color| try graphics.writeColor(color, writer, true);
        if (options.border_width != 0) try writer.print("{f} w\n", .{N(options.border_width)});
        try graphics.dash(writer, options.border_dash_array, options.border_dash_phase, options.border_line_cap);
        try svg.write(writer, path);
        try writer.writeAll(shapePaint(options.color != null, options.border_color != null, options.border_width));
        try drawing.commit(self, state);
    }

    /// Starts a drawing written straight onto a page's content through an
    /// Emitter; `endEmit` keeps it, an error before then drops it.
    fn emitter(self: *Document, page: *Page) graphics.Emitter {
        return .{ .list = &page.contents, .allocator = self.contentAllocator() };
    }

    fn emitBegin(e: graphics.Emitter, page: *const Page, state: graphics.State) !void {
        try state.validate();
        try e.raw("q\n");
        if (!state.empty()) try e.print("/{}{} gs\n", .{ page.state_prefix, stateIndex(page, state) });
    }

    fn endEmit(self: *Document, page: *Page, state: graphics.State) !void {
        if (!state.empty() and stateIndex(page, state) == page.states.items.len) try page.states.append(self.allocator, state);
    }

    fn drawShape(self: *Document, id: u32, options: RectangleOptions, ellipse: bool) !void {
        const page = try self.findPage(id);
        try validNumbers(&.{ options.x, options.y, options.width, options.height, options.border_width });
        if (options.border_width < 0) return error.InvalidBorderWidth;
        const mark = page.contents.items.len;
        errdefer page.contents.shrinkRetainingCapacity(mark);
        const e = self.emitter(page);
        const state = graphics.State{ .fill = options.opacity, .stroke = options.border_opacity, .blend = options.blend_mode };
        try emitBegin(e, page, state);
        // As pdf-lib: the caller supplies the default fill (black when the
        // options name neither color); a stroke color only when given.
        const fill = options.color;
        if (fill) |color| try graphics.emitColor(color, e, false);
        if (options.border_color) |color| try graphics.emitColor(color, e, true);
        const paint = shapePaint(fill != null, options.border_color != null, options.border_width);
        try e.print("{} w\n", .{options.border_width});
        try graphics.emitDash(e, options.border_dash_array, options.border_dash_phase, options.border_line_cap);
        try graphics.emitMatrix(e, options.x, options.y, options.rotate, options.x_skew, options.y_skew);
        if (ellipse) {
            const horizontal = options.width;
            const vertical = options.height;
            const factor = 4 * ((@sqrt(@as(f64, 2)) - 1) / 3);
            const control_x = horizontal * factor;
            const control_y = vertical * factor;
            try validNumbers(&.{ control_x, control_y });
            // Each of the four magnitudes is formatted once, and its
            // negation written as a sign before the same digits (as `{d}`
            // writes it), instead of formatting 21 numbers.
            const Signed = @import("number_format.zig").Signed;
            if (Signed.init(horizontal)) |h| if (Signed.init(vertical)) |v| if (Signed.init(control_x)) |cx| if (Signed.init(control_y)) |cy| {
                // Each magnitude formatted once; a negation is the same
                // digits with the sign flipped, as `{d}` writes it.
                try e.signed("{-0} 0 m\n{-0} {-3} {-2} {-1} 0 {-1} c\n{2} {-1} {0} {-3} {0} 0 c\n{0} {3} {2} {1} 0 {1} c\n{-2} {1} {-0} {3} {-0} 0 c\nh\n", &.{ h, v, cx, cy });
                try e.raw(paint);
                return self.endEmit(page, state);
            };
            try e.print("{} 0 m\n{} {} {} {} 0 {} c\n{} {} {} {} {} 0 c\n{} {} {} {} 0 {} c\n{} {} {} {} {} 0 c\nh\n", .{
                -horizontal, -horizontal, -control_y,  -control_x, -vertical,  -vertical,
                control_x,   -vertical,   horizontal,  -control_y, horizontal, horizontal,
                control_y,   control_x,   vertical,    vertical,   -control_x, vertical,
                -horizontal, control_y,   -horizontal,
            });
        } else {
            try e.print("0 0 m\n0 {} l\n{} {} l\n{} 0 l\nh\n", .{ options.height, options.width, options.height, options.width });
        }
        try e.raw(paint);
        try self.endEmit(page, state);
    }

    /// The operator ending a shape, and its state's restore, as pdf-lib
    /// picks it: fill and stroke, fill, stroke, or only close the path
    /// (which stays current, for a clip that follows).
    fn shapePaint(fill: bool, border_color: bool, border_width: f64) []const u8 {
        return if (fill and border_width != 0) "B\nQ\n" else if (fill) "f\nQ\n" else if (border_color) "S\nQ\n" else "h\nQ\n";
    }

    pub fn drawLine(self: *Document, id: u32, options: LineOptions) !void {
        const page = try self.findPage(id);
        try validNumbers(&.{ options.start.x, options.start.y, options.end.x, options.end.y, options.thickness });
        if (options.thickness < 0) return error.InvalidLineWidth;
        try graphics.validateColor(options.color);
        const mark = page.contents.items.len;
        errdefer page.contents.shrinkRetainingCapacity(mark);
        const e = self.emitter(page);
        const state = graphics.State{ .stroke = options.opacity, .blend = options.blend_mode };
        try emitBegin(e, page, state);
        try graphics.emitColor(options.color, e, true);
        try graphics.emitDash(e, options.dash_array, options.dash_phase, options.line_cap);
        try e.print("{} w\n{} {} m\n{} {} l\nS\nQ\n", .{ options.thickness, options.start.x, options.start.y, options.end.x, options.end.y });
        try self.endEmit(page, state);
    }

    pub fn pushOperators(self: *Document, id: u32, bytes: []const u8) !void {
        const page = try self.findPage(id);
        try page.contents.appendSlice(self.contentAllocator(), bytes);
    }

    pub fn embedImage(self: *Document, input: []const u8, as_jpeg: bool) !ImageInfo {
        if (self.images.items.len == std.math.maxInt(u32)) return error.TooManyImages;
        const image = if (as_jpeg) try image_codec.jpeg(self.allocator, input) else try image_codec.png(self.allocator, input);
        errdefer image.deinit(self.allocator);
        const id: u32 = @intCast(self.images.items.len);
        const batch = try self.newImportBatch();
        errdefer {
            batch.arena.deinit();
            self.allocator.destroy(batch);
        }
        image.reference = (try batch.graph.add(.null)).reference;
        try self.images.ensureUnusedCapacity(self.allocator, 1);
        try self.imports.ensureUnusedCapacity(self.allocator, 1);
        self.imports.appendAssumeCapacity(batch);
        self.images.appendAssumeCapacity(image);
        return .{ .id = id, .width = image.width, .height = image.height };
    }

    pub fn drawImage(self: *Document, id: u32, image_id: u32, options: ImageOptions) !void {
        const page = try self.findPage(id);
        if (image_id >= self.images.items.len) return error.InvalidImage;
        const image = self.images.items[image_id];
        const width = options.width orelse @as(f64, @floatFromInt(image.width));
        const height = options.height orelse @as(f64, @floatFromInt(image.height));
        try validNumbers(&.{ width, height, options.x_skew, options.y_skew });
        const state = graphics.State{ .fill = options.opacity, .blend = options.blend_mode };
        const existing = std.mem.indexOfScalar(u32, page.image_ids.items, image_id);
        const slot = existing orelse page.image_ids.items.len;
        if (existing == null) try page.image_ids.ensureUnusedCapacity(self.allocator, 1);
        try self.drawXObject(page, slot, false, width, height, state, options);
        if (existing == null) page.image_ids.appendAssumeCapacity(image_id);
    }

    pub fn drawPage(self: *Document, id: u32, embedded_id: u32, options: ImageOptions) !void {
        const page = try self.findPage(id);
        if (embedded_id >= self.embedded.items.len) return error.InvalidEmbeddedPage;
        const existing = std.mem.indexOfScalar(u32, page.embedded_ids.items, embedded_id);
        const slot = existing orelse page.embedded_ids.items.len;
        if (existing == null) try page.embedded_ids.ensureUnusedCapacity(self.allocator, 1);
        try self.drawXObject(page, slot, true, options.width orelse 1, options.height orelse 1, .{ .fill = options.opacity, .blend = options.blend_mode }, options);
        if (existing == null) page.embedded_ids.appendAssumeCapacity(embedded_id);
    }

    fn drawXObject(self: *Document, page: *Page, slot: usize, form: bool, width: f64, height: f64, state: graphics.State, options: ImageOptions) !void {
        try validNumbers(&.{ width, height, options.x_skew, options.y_skew });
        var drawing = self.startDrawing(page);
        defer drawing.end();
        const output = &drawing.output;
        const writer = &output.writer;
        try beginDrawing(writer, page, state);
        try graphics.matrix(writer, options.x, options.y, options.rotate, 0, 0, false);
        try writer.print("{f} 0 0 {f} 0 0 cm\n", .{ N(width), N(height) });
        const horizontal_skew = @tan(options.x_skew);
        const vertical_skew = @tan(options.y_skew);
        try validNumbers(&.{ horizontal_skew, vertical_skew });
        try writer.print("1 {f} {f} 1 0 0 cm\n/{s}{s}{d} Do\nQ\n", .{ N(horizontal_skew), N(vertical_skew), page.image_prefix, if (form) "P" else "", slot });
        try drawing.commit(self, state);
    }

    fn imageObject(allocator: Allocator, image: *const image_codec.Image, mask: bool) !parser.Object {
        const space = if (mask or image.space == .gray) "DeviceGray" else if (image.space == .cmyk) "DeviceCMYK" else "DeviceRGB";
        return makeDictionary(allocator, &.{
            .{ .key = "Type", .value = .{ .name = "XObject" } },
            .{ .key = "Subtype", .value = .{ .name = "Image" } },
            .{ .key = "Width", .value = .{ .integer = image.width } },
            .{ .key = "Height", .value = .{ .integer = image.height } },
            .{ .key = "BitsPerComponent", .value = .{ .integer = if (mask) 8 else image.bits } },
            .{ .key = "ColorSpace", .value = .{ .name = space } },
            .{ .key = "Filter", .value = .{ .name = if (image.jpeg and !mask) "DCTDecode" else "FlateDecode" } },
        });
    }

    fn stateIndex(page: *const Page, state: graphics.State) usize {
        for (page.states.items, 0..) |existing, index| if (std.meta.eql(existing, state)) return index;
        return page.states.items.len;
    }

    fn beginDrawing(writer: *Writer, page: *const Page, state: graphics.State) !void {
        try state.validate();
        try writer.writeAll("q\n");
        if (!state.empty()) try writer.print("/{s}{d} gs\n", .{ page.state_prefix, stateIndex(page, state) });
    }

    /// Writes a drawing straight onto the end of a page's content; dropped
    /// again unless committed.
    const Drawing = struct {
        output: Writer.Allocating,
        page: *Page,
        mark: usize,
        committed: bool = false,

        fn end(self: *Drawing) void {
            var list = self.output.toArrayList();
            if (!self.committed) list.shrinkRetainingCapacity(self.mark);
            self.page.contents = list;
        }

        fn commit(self: *Drawing, document: *Document, state: graphics.State) !void {
            if (!state.empty() and stateIndex(self.page, state) == self.page.states.items.len) try self.page.states.append(document.allocator, state);
            self.committed = true;
        }
    };

    fn startDrawing(self: *Document, page: *Page) Drawing {
        const mark = page.contents.items.len;
        return .{ .output = .fromArrayList(self.contentAllocator(), &page.contents), .page = page, .mark = mark };
    }

    pub fn save(self: *const Document, allocator: Allocator) ![]u8 {
        return self.saveWithOptions(allocator, .{});
    }

    /// `auto`: classic tables, but object-stream sources keep their
    /// unmodified containers behind a cross-reference stream.
    pub const SaveFormat = enum { auto, classic, object_streams };
    /// `compress_content`: Flate-compress the page content this document
    /// drew (as pdf-lib does); otherwise it is written uncompressed, which
    /// saves faster and produces larger files.
    pub const SaveOptions = struct { format: SaveFormat = .auto, objects_per_stream: u32 = 50, compress_content: bool = false };

    pub fn saveWithOptions(self: *const Document, allocator: Allocator, options: SaveOptions) ![]u8 {
        var arena = @import("arena.zig").Arena.init(allocator);
        defer arena.deinit();
        var result = try self.buildSnapshotWith(arena.allocator(), null, options.compress_content);
        return switch (options.format) {
            .auto => result.graph.saveAuto(allocator),
            .classic => result.graph.save(allocator),
            .object_streams => result.graph.saveWithObjectStreams(allocator, options.objects_per_stream),
        };
    }

    /// pdf-lib's `isEncrypted`: the trailer names an encryption dictionary.
    pub fn isEncrypted(self: *const Document) bool {
        const source = self.source orelse return false;
        const value = source.trailer.get("Encrypt") orelse return false;
        const resolved = source.dereference(value) catch return false;
        return resolved != .null;
    }

    const BuiltSnapshot = struct { graph: parser.Snapshot, pages: std.AutoHashMapUnmanaged(u32, parser.Object), forms: []parser.Object, tree: parser.Ref };

    fn buildSnapshot(self: *const Document, temporary: Allocator) !BuiltSnapshot {
        return self.buildSnapshotSelected(temporary, null);
    }

    fn buildSnapshotSelected(self: *const Document, temporary: Allocator, selected: ?u32) !BuiltSnapshot {
        return self.buildSnapshotWith(temporary, selected, false);
    }

    fn buildSnapshotWith(self: *const Document, temporary: Allocator, selected: ?u32, compress_content: bool) !BuiltSnapshot {
        const empty = parser.Object{ .dictionary = &.{} };
        var snapshot = try self.baseSnapshot(temporary);
        const form_references = try temporary.alloc(parser.Object, self.embedded.items.len);
        for (self.embedded.items, form_references) |definition, *reference| reference.* = .{ .reference = definition.reference };
        var annotation_overrides: std.AutoHashMapUnmanaged(u32, parser.Object) = .empty;
        for (self.annotation_transforms.items) |event| try self.applyAnnotationTransform(&snapshot, &annotation_overrides, event);
        const page_tree: parser.Object = if (self.tree_reference) |reference| .{ .reference = reference } else try snapshot.add(empty);
        const font_references = try temporary.alloc(parser.Object, fonts.len + self.custom.items.len);
        const page_fonts = try temporary.alloc(FontNames, self.registry.items.len);
        for (self.registry.items, page_fonts) |page, *names| {
            names.* = try FontNames.scan(temporary, page.contents.items, page.font_prefix, font_references.len, self.aliases.items.len);
            for (page.selected_fonts.items) |font| names.select(font);
        }
        for (fonts, font_references[0..fonts.len], 0..) |font, *reference, index| {
            // Standard fonts are written only when something can reference
            // them: a reserved ref (embedded or used by a form appearance) or
            // a page content stream that selects their resource name.
            reference.* = .null;
            if (self.standard_references[index] == null) {
                var used = false;
                for (page_fonts) |names| {
                    if (names.has(index)) used = true;
                }
                if (!used) continue;
            }
            const object = try standardFontObject(temporary, @intCast(index), font);
            if (self.standard_references[index]) |reserved| {
                if (!self.frozenObject(reserved)) try snapshot.replace(reserved, object);
                reference.* = .{ .reference = reserved };
            } else reference.* = try snapshot.add(object);
        }
        for (self.custom.items, font_references[fonts.len..]) |font, *reference| reference.* = if (font.reference != null and self.frozenObject(font.reference.?)) .{ .reference = font.reference.? } else try font.embed(&snapshot, self.allocator);
        const alias_references = try temporary.alloc(parser.Object, self.aliases.items.len);
        for (self.aliases.items, alias_references) |alias, *reference| {
            if (!self.frozenObject(alias.reference)) try snapshot.replace(alias.reference, try standardFontObject(temporary, alias.standard, alias.name));
            reference.* = .{ .reference = alias.reference };
        }
        const image_references = try temporary.alloc(parser.Object, self.images.items.len);
        for (self.images.items, image_references) |image, *reference| {
            if (image.reference) |reserved| if (self.frozenObject(reserved)) {
                reference.* = .{ .reference = reserved };
                continue;
            };
            var dictionary = try imageObject(temporary, image, false);
            if (image.alpha) |alpha| {
                var mask = try imageObject(temporary, image, true);
                const decode = [_]parser.Object{ .{ .integer = 0 }, .{ .integer = 1 } };
                mask = try parser.put(temporary, mask, "Decode", .{ .array = try temporary.dupe(parser.Object, &decode) });
                const mask_reference = try snapshot.add(.{ .stream = .{ .dictionary = mask.dictionary, .data = alpha } });
                dictionary = try parser.put(temporary, dictionary, "SMask", mask_reference);
            }
            if (image.space == .cmyk) {
                const decode = [_]parser.Object{ .{ .integer = 1 }, .{ .integer = 0 }, .{ .integer = 1 }, .{ .integer = 0 }, .{ .integer = 1 }, .{ .integer = 0 }, .{ .integer = 1 }, .{ .integer = 0 } };
                dictionary = try parser.put(temporary, dictionary, "Decode", .{ .array = try temporary.dupe(parser.Object, &decode) });
            }
            const object = parser.Object{ .stream = .{ .dictionary = dictionary.dictionary, .data = image.data } };
            if (image.reference) |reserved| {
                try snapshot.replace(reserved, object);
                reference.* = .{ .reference = reserved };
            } else reference.* = try snapshot.add(object);
        }
        var kids: std.ArrayList(parser.Object) = .empty;
        var emitted: std.AutoHashMapUnmanaged(u32, parser.Object) = .empty;
        for (self.registry.items, page_fonts) |page, names| {
            // A page as copied: its source text (embedded pages read the
            // rebuilt dictionary).
            if (page.copied_text) |text| if (self.embedded.items.len == 0 and !annotation_overrides.contains(page.id) and text.applies(page)) {
                const dictionary = try parser.put(temporary, page.original.?, "Parent", page_tree);
                try snapshot.replaceCopied(text.reference, dictionary, try text.copied(temporary, page_tree.reference));
                try emitted.put(temporary, page.id, .{ .reference = text.reference });
                continue;
            };
            var page_entries = try parser.DictionaryBuilder.init(temporary, page.original orelse empty, 12);
            if (page.form_annots) |annots| try page_entries.set(temporary, "Annots", annots);
            if (annotation_overrides.get(page.id)) |value| try page_entries.set(temporary, "Annots", value);
            try page_entries.set(temporary, "Type", .{ .name = "Page" });
            try page_entries.set(temporary, "Parent", page_tree);
            const coordinates = [_]parser.Object{
                .{ .real = page.origin[0] },                   .{ .real = page.origin[1] },
                .{ .real = page.origin[0] + page.size.width }, .{ .real = page.origin[1] + page.size.height },
            };
            try page_entries.set(temporary, "MediaBox", .{ .array = try temporary.dupe(parser.Object, &coordinates) });
            for (box_keys, page.boxes) |key, optional| {
                if (optional) |box| {
                    const values = [_]parser.Object{ .{ .real = box.x }, .{ .real = box.y }, .{ .real = box.x + box.width }, .{ .real = box.y + box.height } };
                    try page_entries.set(temporary, key, .{ .array = try temporary.dupe(parser.Object, &values) });
                }
            }
            // A page without its own /Rotate inherits the page tree's, as
            // in pdf-lib, which writes none for it.
            if (page.own_rotation or page.rotation != self.treeRotation()) {
                try page_entries.set(temporary, "Rotate", .{ .integer = page.rotation });
            } else page_entries.remove("Rotate");
            var resources_value = if (page_entries.get("Resources")) |raw| try snapshot.dereference(raw) else empty;
            if (resources_value == .null) resources_value = empty;
            var resources = try parser.DictionaryBuilder.init(temporary, resources_value, 4);
            if (page.form_xobjects) |xobjects| try resources.set(temporary, "XObject", xobjects);
            var font_value = if (resources.get("Font")) |raw| try snapshot.dereference(raw) else empty;
            if (font_value == .null) font_value = empty;
            var font_dictionary = try parser.DictionaryBuilder.init(temporary, font_value, 0);
            for (font_references, 0..) |reference, index| {
                if (reference == .null or !names.has(index)) continue;
                const name = try std.fmt.allocPrint(temporary, "{s}{d}", .{ page.font_prefix, index });
                try font_dictionary.set(temporary, name, reference);
            }
            for (alias_references, 0..) |reference, index| {
                if (!names.has(alias_start + index)) continue;
                const name = try std.fmt.allocPrint(temporary, "{s}{d}", .{ page.font_prefix, alias_start + index });
                try font_dictionary.set(temporary, name, reference);
            }
            try resources.set(temporary, "Font", font_dictionary.object());
            if (page.image_ids.items.len > 0 or page.embedded_ids.items.len > 0) {
                var xobject_value = if (resources.get("XObject")) |raw| try snapshot.dereference(raw) else empty;
                if (xobject_value == .null) xobject_value = empty;
                var xobjects = try parser.DictionaryBuilder.init(temporary, xobject_value, page.image_ids.items.len + page.embedded_ids.items.len);
                for (page.image_ids.items, 0..) |id, index| {
                    const name = try std.fmt.allocPrint(temporary, "{s}{d}", .{ page.image_prefix, index });
                    try xobjects.set(temporary, name, image_references[id]);
                }
                for (page.embedded_ids.items, 0..) |id, index| {
                    const name = try std.fmt.allocPrint(temporary, "{s}P{d}", .{ page.image_prefix, index });
                    try xobjects.set(temporary, name, form_references[id]);
                }
                try resources.set(temporary, "XObject", xobjects.object());
            }
            if (page.states.items.len > 0) {
                var state_value = if (resources.get("ExtGState")) |raw| try snapshot.dereference(raw) else empty;
                if (state_value == .null) state_value = empty;
                var states = try parser.DictionaryBuilder.init(temporary, state_value, page.states.items.len);
                for (page.states.items, 0..) |state, index| {
                    var dictionary_state = try parser.put(temporary, empty, "Type", .{ .name = "ExtGState" });
                    if (state.fill) |opacity| dictionary_state = try parser.put(temporary, dictionary_state, "ca", .{ .real = opacity });
                    if (state.stroke) |opacity| dictionary_state = try parser.put(temporary, dictionary_state, "CA", .{ .real = opacity });
                    if (state.blend) |blend| dictionary_state = try parser.put(temporary, dictionary_state, "BM", .{ .name = @tagName(blend) });
                    const name = try std.fmt.allocPrint(temporary, "{s}{d}", .{ page.state_prefix, index });
                    try states.set(temporary, name, try snapshot.add(dictionary_state));
                }
                try resources.set(temporary, "ExtGState", states.object());
            }
            try page_entries.set(temporary, "Resources", resources.object());
            if (page.contents.items.len != 0 or page.boundaries.items.len != 0 or page.transforms.items.len != 0) {
                var contents: std.ArrayList(parser.Object) = .empty;
                var reverse = page.transforms.items.len;
                while (reverse > 0) {
                    reverse -= 1;
                    const matrix = page.transforms.items[reverse].matrix;
                    const prefix = try std.fmt.allocPrint(temporary, "q\n{d} {d} {d} {d} {d} {d} cm\n", .{ matrix[0], matrix[1], matrix[2], matrix[3], matrix[4], matrix[5] });
                    try contents.append(temporary, try snapshot.add(.{ .stream = .{ .dictionary = &.{}, .data = prefix } }));
                }
                if (page_entries.get("Contents")) |original| {
                    // Damaged files: missing contents read as none; contents
                    // that cannot be parsed are kept by reference, unread, as
                    // pdf-lib writes back objects it could not parse.
                    const resolved: parser.Object = snapshot.dereference(original) catch |failure| switch (failure) {
                        error.OutOfMemory => return failure,
                        error.MissingPdfObject => .null,
                        else => if (original == .reference) .{ .stream = .{ .dictionary = &.{}, .data = "" } } else return failure,
                    };
                    if (resolved != .null) {
                        try contents.append(temporary, try snapshot.add(.{ .stream = .{ .dictionary = &.{}, .data = "q\n" } }));
                        if (resolved == .array) try contents.appendSlice(temporary, resolved.array) else if (resolved == .stream or original == .reference) try contents.append(temporary, original) else return error.InvalidPageContents;
                        try contents.append(temporary, try snapshot.add(.{ .stream = .{ .dictionary = &.{}, .data = "\nQ\n" } }));
                    }
                }
                var start: usize = 0;
                // The compressor's state (some 400 KB) comes from the
                // document's allocator and is freed after each segment: in
                // `temporary` it would stay until the save returns.
                for (0..page.boundaries.items.len + 1) |segment| {
                    const end = if (segment < page.boundaries.items.len) page.boundaries.items[segment] else page.contents.items.len;
                    const segment_data = page.contents.items[start..end];
                    const segment_stream: parser.Object = if (compress_content and segment_data.len > 0)
                        .{ .stream = .{ .dictionary = try temporary.dupe(@import("objects.zig").Entry, &.{.{ .key = "Filter", .value = .{ .name = "FlateDecode" } }}), .data = try @import("zlib_deflate.zig").compress(temporary, self.allocator, segment_data) } }
                    else
                        .{ .stream = .{ .dictionary = &.{}, .data = segment_data } };
                    try contents.append(temporary, try snapshot.add(segment_stream));
                    for (page.transforms.items) |event| {
                        if (event.segment == segment) try contents.append(temporary, try snapshot.add(.{ .stream = .{ .dictionary = &.{}, .data = "\nQ\n" } }));
                    }
                    start = end;
                }
                try page_entries.set(temporary, "Contents", .{ .array = try contents.toOwnedSlice(temporary) });
            }
            const dictionary = page_entries.object();
            const reference = if (page.reference) |reference| blk: {
                try snapshot.replace(reference, dictionary);
                break :blk parser.Object{ .reference = reference };
            } else try snapshot.add(dictionary);
            try emitted.put(temporary, page.id, reference);
        }
        for (self.pages.items) |page| try kids.append(temporary, emitted.get(page.id).?);
        for (self.embedded.items, form_references, 0..) |definition, reference, index| {
            if (definition.frozen == null and selected != null and selected.? != index) continue;
            if (self.frozenObject(reference.reference)) continue;
            const form = definition.frozen orelse try embedded_pages.form(&snapshot, if (definition.source) |id| try snapshot.dereference(emitted.get(id).?) else definition.original.?, definition, self.allocator);
            try snapshot.replace(reference.reference, form);
        }
        var tree = try parser.DictionaryBuilder.init(temporary, .{ .dictionary = self.tree_entries }, 3);
        try tree.set(temporary, "Type", .{ .name = "Pages" });
        try tree.set(temporary, "Count", .{ .integer = @intCast(self.pages.items.len) });
        try tree.set(temporary, "Kids", .{ .array = try kids.toOwnedSlice(temporary) });
        try snapshot.replace(page_tree.reference, tree.object());
        const root = snapshot.trailer.get("Root");
        var catalog = if (root) |value| try snapshot.dereference(value) else try parser.put(temporary, empty, "Type", .{ .name = "Catalog" });
        catalog = try parser.put(temporary, catalog, "Pages", page_tree);
        if (root != null and root.? == .reference) try snapshot.replace(root.?.reference, catalog) else snapshot.trailer = try parser.put(temporary, snapshot.trailer, "Root", try snapshot.add(catalog));
        return .{ .graph = snapshot, .pages = emitted, .forms = form_references, .tree = page_tree.reference };
    }
};

fn makeDictionary(allocator: Allocator, entries: []const parser.objects.Entry) !parser.Object {
    return .{ .dictionary = try allocator.dupe(parser.objects.Entry, entries) };
}

/// The font resources (`/{prefix}{index}`) that page content selects, found
/// in one pass over the content. A name must end at a PDF delimiter, so
/// `/F1` does not match `/F10`.
const FontNames = struct {
    regular: std.DynamicBitSetUnmanaged,
    aliases: std.DynamicBitSetUnmanaged,

    fn scan(allocator: Allocator, contents: []const u8, prefix: []const u8, regular_count: usize, alias_count: usize) !FontNames {
        var names = FontNames{ .regular = try .initEmpty(allocator, regular_count), .aliases = try .initEmpty(allocator, alias_count) };
        var start: usize = 0;
        while (std.mem.indexOfScalarPos(u8, contents, start, '/')) |slash| {
            start = slash + 1;
            if (!std.mem.startsWith(u8, contents[start..], prefix)) continue;
            const first = start + prefix.len;
            var at = first;
            var value: u64 = 0;
            while (at < contents.len and std.ascii.isDigit(contents[at]) and at - first < 18) : (at += 1) value = value * 10 + (contents[at] - '0');
            if (at == first or (at - first > 1 and contents[first] == '0')) continue;
            if (at != contents.len and std.mem.indexOfScalar(u8, " \t\r\n\x0c\x00()<>[]{}/%", contents[at]) == null) continue;
            if (value < regular_count) {
                names.regular.set(@intCast(value));
            } else if (value >= alias_start and value - alias_start < alias_count) names.aliases.set(@intCast(value - alias_start));
        }
        return names;
    }

    fn select(self: *FontNames, index: usize) void {
        if (index >= alias_start) {
            if (index - alias_start < self.aliases.bit_length) self.aliases.set(index - alias_start);
        } else if (index < self.regular.bit_length) self.regular.set(index);
    }

    fn has(self: FontNames, index: usize) bool {
        if (index >= alias_start) return index - alias_start < self.aliases.bit_length and self.aliases.isSet(index - alias_start);
        return index < self.regular.bit_length and self.regular.isSet(index);
    }
};

fn usesFontName(contents: []const u8, prefix: []const u8, index: usize) bool {
    var buffer: [4096]u8 = undefined;
    var fixed = std.heap.FixedBufferAllocator.init(&buffer);
    const regular = if (index >= alias_start) 0 else index + 1;
    const aliases = if (index >= alias_start) index - alias_start + 1 else 0;
    const names = FontNames.scan(fixed.allocator(), contents, prefix, regular, aliases) catch return true;
    return names.has(index);
}

test "font resource names match whole PDF names only" {
    try std.testing.expect(usesFontName("BT\n/F4 12 Tf", "F", 4));
    try std.testing.expect(!usesFontName("BT\n/F40 12 Tf", "F", 4));
    try std.testing.expect(usesFontName("/F40 12 Tf /F4", "F", 4));
    try std.testing.expect(usesFontName("/BMF1/F2", "BMF", 1));
    try std.testing.expect(!usesFontName("", "F", 0));
}

fn standardFontObject(allocator: Allocator, standard: u32, name: []const u8) !parser.Object {
    var dictionary = try makeDictionary(allocator, &.{
        .{ .key = "Type", .value = .{ .name = "Font" } },
        .{ .key = "Subtype", .value = .{ .name = "Type1" } },
        .{ .key = "BaseFont", .value = .{ .name = name } },
    });
    if (standard < 12) dictionary = try parser.put(allocator, dictionary, "Encoding", .{ .name = "WinAnsiEncoding" });
    return dictionary;
}

pub fn decodeText(allocator: Allocator, bytes: []const u8) ![]u8 {
    var output: std.ArrayList(u8) = .empty;
    errdefer output.deinit(allocator);
    if (std.mem.startsWith(u8, bytes, "\xfe\xff") or std.mem.startsWith(u8, bytes, "\xff\xfe")) {
        if (bytes.len % 2 != 0) return error.InvalidMetadataEncoding;
        // Two bytes become at most three; a surrogate pair's four, four.
        try output.ensureTotalCapacity(allocator, bytes.len / 2 * 3);
        const endian: std.builtin.Endian = if (bytes[0] == 0xfe) .big else .little;
        var position: usize = 2;
        while (position < bytes.len) {
            const first = std.mem.readInt(u16, bytes[position..][0..2], endian);
            position += 2;
            var codepoint: u21 = first;
            if (first >= 0xd800 and first <= 0xdbff) {
                if (position == bytes.len) return error.InvalidMetadataEncoding;
                const second = std.mem.readInt(u16, bytes[position..][0..2], endian);
                position += 2;
                if (second < 0xdc00 or second > 0xdfff) return error.InvalidMetadataEncoding;
                codepoint = 0x10000 + ((@as(u21, first) - 0xd800) << 10) + second - 0xdc00;
            } else if (first >= 0xdc00 and first <= 0xdfff) return error.InvalidMetadataEncoding;
            appendUtf8(&output, codepoint);
        }
    } else {
        // PDFDocEncoding: plain ASCII is itself.
        for (bytes) |byte| {
            if ((byte >= 0x18 and byte <= 0x1f) or byte >= 0x7f) break;
        } else return allocator.dupe(u8, bytes);
        const accents = [_]u21{ 0x2d8, 0x2c7, 0x2c6, 0x2d9, 0x2dd, 0x2db, 0x2da, 0x2dc };
        const symbols = [_]u21{ 0x2022, 0x2020, 0x2021, 0x2026, 0x2014, 0x2013, 0x192, 0x2044, 0x2039, 0x203a, 0x2212, 0x2030, 0x201e, 0x201c, 0x201d, 0x2018, 0x2019, 0x201a, 0x2122, 0xfb01, 0xfb02, 0x141, 0x152, 0x160, 0x178, 0x17d, 0x131, 0x142, 0x153, 0x161, 0x17e };
        try output.ensureTotalCapacity(allocator, bytes.len * 3);
        for (bytes) |byte| {
            const codepoint: u21 = if (byte >= 0x18 and byte <= 0x1f) accents[byte - 0x18] else if (byte >= 0x80 and byte <= 0x9e) symbols[byte - 0x80] else if (byte == 0xa0) 0x20ac else if (byte == 0x7f or byte == 0x9f or byte == 0xad) 0xfffd else byte;
            appendUtf8(&output, codepoint);
        }
    }
    return output.toOwnedSlice(allocator);
}

/// Appends `codepoint` (not a surrogate) as UTF-8 within reserved capacity.
fn appendUtf8(output: *std.ArrayList(u8), codepoint: u21) void {
    var buffer: [4]u8 = undefined;
    const length = std.unicode.utf8Encode(codepoint, &buffer) catch unreachable;
    output.appendSliceAssumeCapacity(buffer[0..length]);
}

fn validNumbers(values: []const f64) !void {
    for (values) |value| if (!std.math.isFinite(value)) return error.NonFiniteNumber;
}

fn validSize(width: f64, height: f64) !void {
    try validNumbers(&.{ width, height });
}

fn validBox(box: Box) !void {
    try validNumbers(&.{ box.x, box.y, box.width, box.height, box.x + box.width, box.y + box.height });
}

pub fn textToHex(allocator: Allocator, text: []const u8) ![]u8 {
    var output: Writer.Allocating = .init(allocator);
    defer output.deinit();
    try writeUnicode(&output.writer, text);
    const bytes = output.written();
    return allocator.dupe(u8, bytes[1 .. bytes.len - 1]);
}

fn writeUnicode(writer: *Writer, text: []const u8) !void {
    var iterator = (try std.unicode.Utf8View.init(text)).iterator();
    try writer.writeAll("<FEFF");
    while (iterator.nextCodepoint()) |codepoint| {
        if (codepoint <= 0xffff) {
            try writer.print("{X:0>4}", .{@as(u16, @intCast(codepoint))});
        } else {
            const value = codepoint - 0x10000;
            try writer.print("{X:0>4}{X:0>4}", .{ @as(u16, @intCast(0xd800 + (value >> 10))), @as(u16, @intCast(0xdc00 + (value & 0x3ff))) });
        }
    }
    try writer.writeByte('>');
}

test "page handles survive insertion, removal and reattachment" {
    var document = Document.init(std.testing.allocator);
    defer document.deinit();
    const original = try document.insertPage(0, 200, 300);
    _ = try document.insertPage(0, 400, 500);
    try std.testing.expectEqual(@as(f64, 200), (try document.getSize(original)).width);
    try document.removePage(1);
    try std.testing.expectEqual(@as(f64, 200), (try document.getSize(original)).width);
    try document.insertExistingPage(0, original);
    try std.testing.expectEqual(original, document.pages.items[0].id);
}

test "failed text drawing does not mutate the stream" {
    var document = Document.init(std.testing.allocator);
    defer document.deinit();
    const page = try document.insertPage(0, 200, 300);
    try document.drawText(page, "Hello (PDF) \\", .{});
    const length = document.pages.items[0].contents.items.len;
    try std.testing.expectError(error.CharacterNotInWinAnsi, document.drawText(page, "hello \xe4\xb8\xad", .{}));
    try std.testing.expectEqual(length, document.pages.items[0].contents.items.len);
}

test "all document allocations are released including failed allocations" {
    try checkAllocationFailures(exerciseDocument, .{});
}

test "load and edit release every allocation when allocation fails" {
    var original = Document.init(std.testing.allocator);
    defer original.deinit();
    const page = try original.insertPage(0, 200, 300);
    try original.setMetadata(0, "Ti\xe1\xba\xbfng Vi\xe1\xbb\x87t \xf0\x9f\x93\x84");
    try original.drawText(page, "Original text", .{});
    const bytes = try original.save(std.testing.allocator);
    defer std.testing.allocator.free(bytes);
    try checkAllocationFailures(exerciseLoad, .{bytes});
}

fn checkAllocationFailures(comptime function: anytype, arguments: anytype) !void {
    var backing = std.testing.FailingAllocator.init(std.testing.allocator, .{ .resize_fail_index = 0 });
    try std.testing.checkAllAllocationFailures(backing.allocator(), function, arguments);
}

test "page imports are atomic and release every allocation on failure" {
    var donor = Document.init(std.testing.allocator);
    defer donor.deinit();
    const first = try donor.insertPage(0, 200, 300);
    _ = try donor.insertPage(1, 400, 500);
    try donor.drawText(first, "Copied text", .{});
    try checkAllocationFailures(exerciseCopy, .{&donor});
}

fn exerciseCopy(allocator: Allocator, donor: *const Document) !void {
    var target = Document.init(allocator);
    defer target.deinit();
    _ = try target.insertPage(0, 100, 100);
    const ids = target.copyPages(donor, &.{ 1, 0 }, allocator) catch |failure| {
        try std.testing.expectEqual(@as(usize, 1), target.pages.items.len);
        try std.testing.expectEqual(@as(usize, 1), target.registry.items.len);
        try std.testing.expectEqual(@as(usize, 0), target.imports.items.len);
        try std.testing.expectEqual(@as(u32, 1), target.next_id);
        return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    };
    defer allocator.free(ids);
    try target.insertExistingPage(1, ids[0]);
    try target.insertExistingPage(0, ids[1]);
    const output = target.save(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer allocator.free(output);
    var reopened = Document.load(allocator, output) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer reopened.deinit();
    try std.testing.expectEqual(@as(usize, 3), reopened.pages.items.len);
    try std.testing.expectEqual(@as(f64, 200), reopened.pages.items[0].size.width);
    try std.testing.expectEqual(@as(f64, 400), reopened.pages.items[2].size.width);
}

test "imported graph remains valid after donor destruction" {
    var target = Document.init(std.testing.allocator);
    defer target.deinit();
    {
        var donor = Document.init(std.testing.allocator);
        defer donor.deinit();
        const page = try donor.insertPage(0, 200, 300);
        try donor.drawText(page, "Copied text", .{});
        const ids = try target.copyPages(&donor, &.{0}, std.testing.allocator);
        defer std.testing.allocator.free(ids);
        try target.insertExistingPage(0, ids[0]);
    }
    const bytes = try target.save(std.testing.allocator);
    defer std.testing.allocator.free(bytes);
    try std.testing.expect(std.mem.indexOf(u8, bytes, "436F706965642074657874") != null);
}

test "copied pages are written from their source text until they change" {
    const allocator = std.testing.allocator;
    var original = Document.init(allocator);
    defer original.deinit();
    const page = try original.insertPage(0, 200, 300);
    try original.drawText(page, "Copied text", .{});
    const bytes = try original.save(allocator);
    defer allocator.free(bytes);

    var donor = try Document.load(allocator, bytes);
    defer donor.deinit();
    var target = Document.init(allocator);
    defer target.deinit();
    for (0..3) |_| {
        const ids = try target.copyPages(&donor, &.{0}, allocator);
        defer allocator.free(ids);
        try target.insertExistingPage(@intCast(target.pages.items.len), ids[0]);
    }
    try target.setRotation(target.pages.items[1].id, 90);
    try target.drawText(target.pages.items[2].id, "Added", .{});
    for (target.pages.items, [_]bool{ true, false, false }) |copied, unchanged| {
        try std.testing.expect(copied.copied_text != null);
        try std.testing.expectEqual(unchanged, copied.copied_text.?.applies(copied));
    }
    const saved = try target.save(allocator);
    defer allocator.free(saved);
    // The source text, with the new page tree as /Parent.
    const text = (try donor.source.?.templateOf(donor.pages.items[0].reference.?)).?.raw.text;
    const parent = std.mem.indexOf(u8, text, "/Parent ").? + "/Parent ".len;
    const after = parent + std.mem.indexOf(u8, text[parent..], " R").? + " R".len;
    var reopened = try Document.load(allocator, saved);
    defer reopened.deinit();
    const tree = reopened.source.?.trailer;
    const catalog = try reopened.source.?.dereference(tree.get("Root").?);
    var expected: std.Io.Writer.Allocating = .init(allocator);
    defer expected.deinit();
    try expected.writer.print("{s}{d} 0 R{s}", .{ text[0..parent], catalog.get("Pages").?.reference.id, text[after..] });
    try std.testing.expect(std.mem.indexOf(u8, saved, expected.written()) != null);
    try std.testing.expectEqual(@as(usize, 3), reopened.pages.items.len);
    for (reopened.pages.items, [_]i32{ 0, 90, 0 }) |copied, rotation| {
        try std.testing.expectEqual(rotation, copied.rotation);
        try std.testing.expectEqual(@as(f64, 200), copied.size.width);
    }
}

test "pages copied from an unmodified loaded document keep its stream data after it is freed" {
    var original = Document.init(std.testing.allocator);
    defer original.deinit();
    const page = try original.insertPage(0, 200, 300);
    try original.drawText(page, "Shared stream", .{});
    const bytes = try original.save(std.testing.allocator);
    defer std.testing.allocator.free(bytes);

    var target = Document.init(std.testing.allocator);
    defer target.deinit();
    {
        var donor = try Document.load(std.testing.allocator, bytes);
        defer donor.deinit();
        try std.testing.expect(donor.pristineForCopy());
        for (0..2) |_| {
            const ids = try target.copyPages(&donor, &.{0}, std.testing.allocator);
            defer std.testing.allocator.free(ids);
            try target.insertExistingPage(@intCast(target.pages.items.len), ids[0]);
        }
        try std.testing.expectEqual(@as(usize, 1), target.shared_sources.items.len);
    }
    const saved = try target.save(std.testing.allocator);
    defer std.testing.allocator.free(saved);
    var reopened = try Document.load(std.testing.allocator, saved);
    defer reopened.deinit();
    try std.testing.expectEqual(@as(usize, 2), reopened.pages.items.len);
    var expected = try Document.load(std.testing.allocator, bytes);
    defer expected.deinit();
    const firstStream = struct {
        fn get(source: *parser.Source, page_object: parser.Object) !parser.Object {
            const contents = try source.dereference(page_object.get("Contents").?);
            return if (contents == .array) source.dereference(contents.array[contents.array.len - 1]) else contents;
        }
    }.get;
    const want = try firstStream(expected.source.?, expected.pages.items[0].original.?);
    for (reopened.pages.items) |copied| {
        const contents = try firstStream(reopened.source.?, copied.original.?);
        try std.testing.expect(contents == .stream and want == .stream);
        try std.testing.expectEqualSlices(u8, want.stream.data, contents.stream.data);
    }
}

test "drawing with graphics resources is transactional under allocation failure" {
    try checkAllocationFailures(exerciseGraphics, .{});
}

test "SVG drawing is atomic and releases every allocation on failure" {
    try checkAllocationFailures(exerciseSvg, .{});
}

test "wrapped drawing leaves no partial stream or graphics state on allocation failure" {
    try checkAllocationFailures(exerciseWrappedText, .{});
}

fn exerciseWrappedText(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    const id = try document.insertPage(0, 300, 400);
    document.drawText(id, "AVATAR To Wa - hello native world", .{ .font = 4, .size = 18, .max_width = 80, .word_breaks = &.{ " ", "-" }, .opacity = 0.5 }) catch |failure| {
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].contents.items.len);
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].states.items.len);
        return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    };
    const bytes = document.save(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer allocator.free(bytes);
    var loaded = Document.load(allocator, bytes) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer loaded.deinit();
    try std.testing.expectEqual(@as(usize, 1), loaded.pages.items.len);
}

test "raw operator append is atomic under allocation failure" {
    try checkAllocationFailures(exerciseOperators, .{});
}

test "content transforms and stream reset release every failed allocation" {
    try checkAllocationFailures(exerciseContentTransforms, .{});
}

test "image embedding drawing and save release every failed allocation" {
    try checkAllocationFailures(exerciseImages, .{});
}

const test_custom_info = custom_fonts.Info{ .name = "NativeCustomFont", .units_per_em = 1000, .ascent = 800, .descent = -200, .cap_height = 700, .x_height = 500, .italic_angle = 0, .bbox = .{ -10, -200, 900, 800 }, .flags = 4 };
const test_custom_glyphs = [_]custom_fonts.Glyph{
    .{ .id = 1, .width = 600, .code_points = &.{0x41} },
    .{ .id = 3, .width = 900, .code_points = &.{ 0x66, 0x66, 0x69 } },
    .{ .id = 4, .width = 1000, .code_points = &.{0x1f600} },
};

test "custom fonts own data and serialize ligature and supplementary Unicode maps" {
    var document = Document.init(std.testing.allocator);
    defer document.deinit();
    const page = try document.insertPage(0, 300, 400);
    var bytes = [_]u8{ 1, 2, 3 };
    const id = try document.embedCustomFont(&bytes, test_custom_info, &test_custom_glyphs);
    @memset(&bytes, 0);
    try std.testing.expectEqualSlices(u8, &.{ 1, 2, 3 }, (try document.customFont(id)).data);
    try document.drawGlyphLines(page, &.{&.{ 1, 3, 4 }}, .{ .font = id });
    const saved = try document.save(std.testing.allocator);
    defer std.testing.allocator.free(saved);
    var parsed = try Document.load(std.testing.allocator, saved);
    defer parsed.deinit();
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    var found = false;
    var iterator = parsed.source.?.entries.iterator();
    while (iterator.next()) |entry| {
        if (!entry.value_ptr.active) continue;
        const value = try parsed.source.?.resolve(.{ .id = entry.key_ptr.*, .generation = entry.value_ptr.generation }, 0);
        const mapping = value.get("ToUnicode") orelse continue;
        const bytes_decoded = try @import("filters.zig").decode(arena.allocator(), try parsed.source.?.dereference(mapping));
        try std.testing.expect(std.mem.indexOf(u8, bytes_decoded, "<0003> <006600660069>") != null);
        try std.testing.expect(std.mem.indexOf(u8, bytes_decoded, "<0004> <D83DDE00>") != null);
        found = true;
    }
    try std.testing.expect(found);
    try std.testing.expectError(error.InvalidCustomGlyph, document.updateCustomFont(id, "new", &.{ test_custom_glyphs[1], test_custom_glyphs[0] }));
    try std.testing.expectEqualSlices(u8, &.{ 1, 2, 3 }, (try document.customFont(id)).data);
}

test "custom font registration replacement drawing and save release every failed allocation" {
    try checkAllocationFailures(exerciseCustomFonts, .{});
}

test "standard font aliases own names and release every failed allocation" {
    try checkAllocationFailures(exerciseFontAliases, .{});
}

test "public page and font reference reservation is stable and allocation atomic" {
    try checkAllocationFailures(exerciseResourceReferences, .{});
}

test "annotation page search releases temporary allocations and follows live page membership" {
    try checkAllocationFailures(exerciseAnnotationSearch, .{});
}

test "context object batches own stream data and commit atomically across failed allocations" {
    try checkAllocationFailures(exerciseContextBridge, .{});
}

test "context collection descriptors release partially constructed nodes on allocation failure" {
    var document = Document.init(std.testing.allocator);
    defer document.deinit();
    try document.syncContextObjects(&.{.{ .reference = .{ .id = 10 }, .data = "<< /Nested [(literal) <ABC> /Name 12 true null 10 0 R << /Empty [] >>] >>" }});
    try document.syncContextObjects(&.{.{ .reference = .{ .id = 11 }, .data = "<< /Length 4 /Tag (raw) >>\nstream\n\x00\xff\r\n\nendstream" }});
    try checkAllocationFailures(exerciseContextDescriptors, .{&document});
}

fn exerciseContextDescriptors(allocator: Allocator, document: *const Document) !void {
    const nodes = document.readContextObject(allocator, .{ .id = 10 }) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer freeContextNodes(allocator, nodes);
    try std.testing.expectEqual(ContextScalarKind.Dictionary, nodes[0].value.kind);
    try std.testing.expectEqualStrings("Nested", nodes[1].value.data);
    try std.testing.expectEqual(@as(usize, 8), nodes[2].count);
    const stream = document.readContextObject(allocator, .{ .id = 11 }) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer freeContextNodes(allocator, stream);
    try std.testing.expectEqual(ContextScalarKind.Stream, stream[0].value.kind);
    try std.testing.expectEqualStrings("\x00\xff\r\n", stream[0].value.data);
    try std.testing.expectEqual(ContextScalarKind.Dictionary, stream[1].value.kind);
}

fn exerciseContextBridge(allocator: Allocator) !void {
    exerciseContextBridgeDocument(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
}

fn exerciseContextBridgeDocument(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    const page = try document.insertPage(0, 300, 400);
    const page_ref = try document.pageReference(page);
    const reference = try document.nextContextReference();
    const unused = try document.nextContextReference();
    try std.testing.expect(page_ref.id != reference.id and reference.id != unused.id);
    try std.testing.expectEqual(@as(u32, 0), try document.contextObjectState(unused));
    const stream_ref = parser.Ref{ .id = 100, .generation = 2 };
    const length_ref = parser.Ref{ .id = 101, .generation = 3 };
    document.claimContextReference(length_ref);
    var body = "<< /Length 101 3 R >>\r\nstream\r\n\x00endstream\xff\r\nendstream".*;
    const before = document.imports.items.len;
    document.syncContextObjects(&.{
        .{ .reference = reference, .data = "[1 true null]" },
        .{ .reference = stream_ref, .data = &body },
        .{ .reference = length_ref, .data = "11" },
        .{ .reference = .{ .id = 102 }, .data = "(line\\n\\050a\\051)" },
        .{ .reference = .{ .id = 103 }, .data = "<aB C>" },
        .{ .reference = .{ .id = 104 }, .data = "102 0 R" },
        .{ .reference = .{ .id = 105 }, .data = "null" },
        .{ .reference = .{ .id = 106 }, .data = "<< /List [1 true null (text\\n) <aB C> 102 0 R << /Child /A#2341 >>] /Empty [] >>" },
        .{ .reference = .{ .id = 100, .generation = 1 } },
    }) catch |failure| {
        try std.testing.expectEqual(before, document.imports.items.len);
        try std.testing.expectEqual(@as(u32, 0), try document.contextObjectState(reference));
        return failure;
    };
    @memset(&body, 'X');
    try std.testing.expectEqual(@as(u32, 2), try document.contextObjectState(stream_ref));
    try std.testing.expect(document.contextObjectIsStream(stream_ref));
    try std.testing.expect(!document.contextObjectIsStream(length_ref));
    try std.testing.expectEqual(@as(u32, 1), try document.contextObjectState(.{ .id = 100, .generation = 1 }));
    try document.syncContextObjects(&.{ .{ .reference = reference }, .{ .reference = reference, .data = "<< /Value 23 >>" } });
    var arena = @import("arena.zig").Arena.init(allocator);
    defer arena.deinit();
    var snapshot = try document.baseSnapshot(arena.allocator());
    const literal = try document.readContextScalar(arena.allocator(), .{ .id = 102 });
    try std.testing.expectEqual(ContextScalarKind.Literal, literal.kind);
    try std.testing.expectEqualStrings("line\\n\\050a\\051", literal.data);
    const hex = try document.readContextScalar(arena.allocator(), .{ .id = 103 });
    try std.testing.expectEqual(ContextScalarKind.Hex, hex.kind);
    try std.testing.expectEqualStrings("aB C", hex.data);
    try std.testing.expectEqual(@as(u32, 102), (try document.readContextScalar(arena.allocator(), .{ .id = 104 })).reference.id);
    try std.testing.expectEqual(ContextScalarKind.Null, (try document.readContextScalar(arena.allocator(), .{ .id = 105 })).kind);
    try std.testing.expectEqual(ContextScalarKind.Unsupported, (try document.readContextScalar(arena.allocator(), page_ref)).kind);
    try std.testing.expectEqual(ContextScalarKind.Missing, (try document.readContextScalar(arena.allocator(), .{ .id = 9999 })).kind);
    const nodes = try document.readContextObject(arena.allocator(), .{ .id = 106 });
    try std.testing.expectEqual(@as(usize, 14), nodes.len);
    try std.testing.expectEqual(ContextScalarKind.Dictionary, nodes[0].value.kind);
    try std.testing.expectEqual(@as(usize, 2), nodes[0].count);
    try std.testing.expectEqualStrings("List", nodes[1].value.data);
    try std.testing.expectEqual(ContextScalarKind.Array, nodes[2].value.kind);
    try std.testing.expectEqual(@as(usize, 7), nodes[2].count);
    try std.testing.expectEqual(@as(f64, 1), nodes[3].value.number);
    try std.testing.expect(nodes[4].value.flag);
    try std.testing.expectEqual(ContextScalarKind.Null, nodes[5].value.kind);
    try std.testing.expectEqualStrings("text\\n", nodes[6].value.data);
    try std.testing.expectEqualStrings("aB C", nodes[7].value.data);
    try std.testing.expectEqual(@as(u32, 102), nodes[8].value.reference.id);
    try std.testing.expectEqualStrings("A#41", nodes[11].value.data);
    try std.testing.expectEqual(@as(usize, 0), nodes[13].count);
    try std.testing.expectEqual(ContextScalarKind.Unsupported, (try document.readContextObject(arena.allocator(), page_ref))[0].value.kind);
    try std.testing.expectEqual(ContextScalarKind.Missing, (try document.readContextObject(arena.allocator(), .{ .id = 106, .generation = 1 }))[0].value.kind);
    try std.testing.expectEqual(@as(i64, 23), (try snapshot.dereference(.{ .reference = reference })).get("Value").?.integer);
    try std.testing.expectEqualStrings("\x00endstream\xff", (try snapshot.dereference(.{ .reference = stream_ref })).stream.data);
    const alias = try document.embedStandardFont(4, "Bridge");
    try std.testing.expect((try document.fontReference(alias)).id > length_ref.id);
    try document.syncContextObjects(&.{.{ .reference = reference }});
    try std.testing.expectEqual(@as(u32, 0), try document.contextObjectState(reference));
    const bytes = try document.save(allocator);
    defer allocator.free(bytes);
    var restored = try Document.load(allocator, bytes);
    defer restored.deinit();
    var graph = try restored.baseSnapshot(arena.allocator());
    try std.testing.expectEqualStrings("line\\n\\050a\\051", (try restored.readContextScalar(arena.allocator(), .{ .id = 102 })).data);
    try std.testing.expectEqualStrings("\x00endstream\xff", (try graph.dereference(.{ .reference = stream_ref })).stream.data);
    try std.testing.expectEqual(@as(u32, 0), try restored.contextObjectState(reference));
    const restored_batches = restored.imports.items.len;
    restored.syncContextObjects(&.{
        .{ .reference = .{ .id = 102 }, .data = "(replaced\\tvalue)" },
        .{ .reference = .{ .id = 103 } },
    }) catch |failure| {
        try std.testing.expectEqual(restored_batches, restored.imports.items.len);
        try std.testing.expectEqual(@as(u32, 2), try restored.contextObjectState(.{ .id = 103 }));
        return failure;
    };
    try std.testing.expectEqualStrings("replaced\\tvalue", (try restored.readContextScalar(arena.allocator(), .{ .id = 102 })).data);
    try std.testing.expectEqual(ContextScalarKind.Missing, (try restored.readContextScalar(arena.allocator(), .{ .id = 103 })).kind);
    const edited_bytes = try restored.save(allocator);
    defer allocator.free(edited_bytes);
    var edited = try Document.load(allocator, edited_bytes);
    defer edited.deinit();
    try std.testing.expectEqualStrings("replaced\\tvalue", (try edited.readContextScalar(arena.allocator(), .{ .id = 102 })).data);
    try std.testing.expectEqual(@as(u32, 0), try edited.contextObjectState(.{ .id = 103 }));
}

fn exerciseAnnotationSearch(allocator: Allocator) !void {
    exerciseAnnotationSearchDocument(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
}

fn exerciseAnnotationSearchDocument(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    try std.testing.expectEqual(null, try document.findPageForAnnotationReference(null));
    _ = try document.insertPage(0, 300, 400);
    const page = try document.insertPage(1, 300, 400);
    const field = try document.createFormField(.CheckBox, "box");
    try document.addCheckBoxWidget(field, page, .{});
    const reference = document.pages.items[1].form_annots.?.array[0].reference;
    const before = document.imports.items.len;
    const result = document.findPageForAnnotationReference(reference) catch |failure| {
        try std.testing.expectEqual(before, document.imports.items.len);
        return failure;
    };
    try std.testing.expectEqual(page, result.?);
    try std.testing.expectEqual(null, try document.findPageForAnnotationReference(null));
    try document.removePage(1);
    try std.testing.expectEqual(null, try document.findPageForAnnotationReference(reference));
    try document.insertExistingPage(0, page);
    try std.testing.expectEqual(page, (try document.findPageForAnnotationReference(reference)).?);
    const bytes = try document.save(allocator);
    defer allocator.free(bytes);
    var loaded = try Document.load(allocator, bytes);
    defer loaded.deinit();
    try std.testing.expectEqual(loaded.pages.items[0].id, (try loaded.findPageForAnnotationReference(reference)).?);
}

fn exerciseResourceReferences(allocator: Allocator) !void {
    exerciseResourceReferencesDocument(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
}

fn exerciseResourceReferencesDocument(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    const page = try document.insertPage(0, 300, 400);
    const before_page = document.imports.items.len;
    const page_ref = document.pageReference(page) catch |failure| {
        try std.testing.expectEqual(before_page, document.imports.items.len);
        try std.testing.expect(document.pages.items[0].reference == null);
        return failure;
    };
    try std.testing.expectEqualDeep(page_ref, try document.pageReference(page));
    try std.testing.expectEqual(before_page + 1, document.imports.items.len);
    const before_font = document.imports.items.len;
    const font_ref = document.fontReference(4) catch |failure| {
        try std.testing.expectEqual(before_font, document.imports.items.len);
        try std.testing.expect(document.standard_references[4] == null);
        return failure;
    };
    try std.testing.expectEqualDeep(font_ref, try document.fontReference(4));
    try std.testing.expectEqual(before_font + 1, document.imports.items.len);
    const alias = try document.embedStandardFont(4, "Helvetica");
    const second = try document.embedStandardFont(4, "Helvetica");
    const alias_ref = try document.fontReference(alias);
    const second_ref = try document.fontReference(second);
    try std.testing.expect(page_ref.id != font_ref.id and font_ref.id != alias_ref.id and alias_ref.id != second_ref.id);
    try document.drawText(page, "Stable refs", .{ .font = alias });
    var arena = @import("arena.zig").Arena.init(allocator);
    defer arena.deinit();
    const built = try document.buildSnapshot(arena.allocator());
    var graph = built.graph;
    try std.testing.expectEqualStrings("Page", (try graph.dereference(.{ .reference = page_ref })).get("Type").?.name);
    for ([_]parser.Ref{ font_ref, alias_ref, second_ref }) |reference| {
        try std.testing.expectEqualStrings("Font", (try graph.dereference(.{ .reference = reference })).get("Type").?.name);
    }
    const bytes = try document.save(allocator);
    defer allocator.free(bytes);
    var loaded = try Document.load(allocator, bytes);
    defer loaded.deinit();
    try std.testing.expectEqualDeep(page_ref, try loaded.pageReference(loaded.pages.items[0].id));
    try std.testing.expectError(error.InvalidPageHandle, document.pageReference(9999));
    try std.testing.expectError(error.InvalidFont, document.fontReference(alias_start + 9999));
    try std.testing.expectError(error.InvalidImage, document.imageReference(9999));
    try std.testing.expectError(error.InvalidEmbeddedPage, document.embeddedPageReference(9999));
}

test "AcroForm edits are atomic and release every failed allocation" {
    var original = Document.init(std.testing.allocator);
    defer original.deinit();
    _ = try original.insertPage(0, 300, 400);
    const initial = try original.save(std.testing.allocator);
    defer std.testing.allocator.free(initial);
    var loaded = try Document.load(std.testing.allocator, initial);
    defer loaded.deinit();
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    const temporary = arena.allocator();
    var graph = try loaded.baseSnapshot(temporary);
    const parent = try graph.add(.null);
    const text = try graph.add(try makeDictionary(temporary, &.{
        .{ .key = "T", .value = .{ .string = "name" } },
        .{ .key = "Parent", .value = parent },
        .{ .key = "V", .value = .{ .string = "Alice" } },
        .{ .key = "Kids", .value = .{ .array = &.{} } },
    }));
    try graph.replace(parent.reference, try makeDictionary(temporary, &.{
        .{ .key = "T", .value = .{ .string = "person" } },
        .{ .key = "FT", .value = .{ .name = "Tx" } },
        .{ .key = "Ff", .value = .{ .integer = 3 } },
        .{ .key = "Kids", .value = .{ .array = try temporary.dupe(parser.Object, &.{text}) } },
    }));
    const appearance = try graph.add(.{ .stream = .{ .dictionary = &.{}, .data = "q Q" } });
    const states = try makeDictionary(temporary, &.{ .{ .key = "Off", .value = appearance }, .{ .key = "Approved", .value = appearance } });
    const checkbox = try graph.add(try makeDictionary(temporary, &.{
        .{ .key = "T", .value = .{ .string = "approval" } },
        .{ .key = "FT", .value = .{ .name = "Btn" } },
        .{ .key = "V", .value = .{ .name = "Off" } },
        .{ .key = "AS", .value = .{ .name = "Off" } },
        .{ .key = "AP", .value = try makeDictionary(temporary, &.{.{ .key = "N", .value = states }}) },
    }));
    const form = try graph.add(try makeDictionary(temporary, &.{.{ .key = "Fields", .value = .{ .array = try temporary.dupe(parser.Object, &.{ parent, checkbox }) } }}));
    const root = graph.trailer.get("Root").?;
    try graph.replace(root.reference, try parser.put(temporary, try graph.dereference(root), "AcroForm", form));
    const fixture = try graph.save(std.testing.allocator);
    defer std.testing.allocator.free(fixture);
    try checkAllocationFailures(exerciseForms, .{fixture});
}

test "field creation widget insertion and checkbox appearances release every failed allocation" {
    try checkAllocationFailures(exerciseCheckBoxCreation, .{});
}

test "text widget preflight insertion regeneration and font size edits release failed allocations" {
    try checkAllocationFailures(exerciseTextWidgets, .{});
}

test "choice option selection and highlighted appearances release failed allocations" {
    try checkAllocationFailures(exerciseChoiceFields, .{});
}

test "radio export normalization selection and appearances release failed allocations" {
    try checkAllocationFailures(exerciseRadioFields, .{});
}

test "push button captions normal down and image appearances release failed allocations" {
    try checkAllocationFailures(exercisePushButtons, .{});
}

test "field removal pruning and multi page flattening release failed allocations" {
    try checkAllocationFailures(exerciseFormLifecycle, .{});
}

test "metadata reads dates language and title preferences release failed allocations" {
    try checkAllocationFailures(exerciseMetadata, .{});
}

test "file attachments and named JavaScript release failed allocations and own their data" {
    try checkAllocationFailures(exerciseDocumentAssets, .{});
}

test "viewer preferences stage native graph changes and release failed allocations" {
    try checkAllocationFailures(exerciseViewerPreferences, .{});
}

fn exerciseViewerPreferences(allocator: Allocator) !void {
    exerciseViewerPreferencesDocument(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
}

fn exerciseViewerPreferencesDocument(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    _ = try document.insertPage(0, 300, 400);
    try std.testing.expect(!try document.hasViewerPreferences());
    try document.ensureViewerPreferences();
    const existing = document.imports.items.len;
    try document.ensureViewerPreferences();
    try std.testing.expectEqual(existing, document.imports.items.len);
    try std.testing.expect(try document.hasViewerPreferences());
    var direction = [_]u8{ 'R', '2', 'L' };
    var ranges = [_]f64{ 0, 3, -1.5, 4.25 };
    try document.setViewerPreference(8, .{ .name = &direction });
    try document.setViewerPreference(12, .{ .ranges = &ranges });
    @memset(&direction, 'X');
    @memset(&ranges, 999);
    try document.setViewerPreference(11, .{ .number = 9 });
    const before = document.imports.items.len;
    document.setViewerPreference(0, .{ .flag = true }) catch |failure| {
        try std.testing.expectEqual(before, document.imports.items.len);
        return failure;
    };
    var arena = @import("arena.zig").Arena.init(allocator);
    defer arena.deinit();
    try std.testing.expect((try document.getViewerPreference(arena.allocator(), 0)).flag.?);
    const bytes = try document.save(allocator);
    defer allocator.free(bytes);
    var restored = try Document.load(allocator, bytes);
    defer restored.deinit();
    try std.testing.expectEqualStrings("R2L", (try restored.getViewerPreference(arena.allocator(), 8)).name.?);
    try std.testing.expectEqual(@as(f64, 9), (try restored.getViewerPreference(arena.allocator(), 11)).number.?);
    try std.testing.expectEqualSlices(f64, &.{ 0, 3, -1.5, 4.25 }, (try restored.getViewerPreference(arena.allocator(), 12)).ranges.?);
}

fn exerciseDocumentAssets(allocator: Allocator) !void {
    exerciseDocumentAssetsDocument(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
}

fn exerciseDocumentAssetsDocument(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    _ = try document.insertPage(0, 300, 400);
    try document.setMetadata(0, "Assets");
    const before_script = document.imports.items.len;
    document.addDocumentJavaScript("start", "console.println('Hello');") catch |failure| {
        try std.testing.expectEqual(before_script, document.imports.items.len);
        return failure;
    };
    var input = [_]u8{ 0, 1, 2, 255 };
    var legacy = [_]u8{ 'f', 'i', 'l', 'e', '.', 'b', 'i', 'n' };
    var mime = [_]u8{ 't', 'e', 'x', 't', '/', 'p', 'l', 'a', 'i', 'n' };
    const before_file = document.imports.items.len;
    document.attachFile(&input, "file-\xce\xa9\xf0\x9f\x93\x84", &legacy, .{
        .mime_type = &mime,
        .description = "Description \xce\xa9",
        .creation_date = "D:20010203040506Z",
        .modification_date = "D:20240229102030Z",
        .af_relationship = "Data",
    }) catch |failure| {
        try std.testing.expectEqual(before_file, document.imports.items.len);
        return failure;
    };
    @memset(&input, 0);
    @memset(&legacy, 0);
    @memset(&mime, 0);
    try document.attachFile(&.{}, "empty.bin", "empty.bin", .{});
    try document.addDocumentJavaScript("start", "console.println('Second');");
    _ = try document.createFormField(.Text, "preserved");
    const bytes = try document.save(allocator);
    defer allocator.free(bytes);
    var restored = try Document.load(allocator, bytes);
    defer restored.deinit();
    var arena = @import("arena.zig").Arena.init(allocator);
    defer arena.deinit();
    var snapshot = try restored.baseSnapshot(arena.allocator());
    const catalog = try snapshot.dereference(snapshot.trailer.get("Root").?);
    const names = try forms.resolveKey(&snapshot, catalog, "Names");
    const files = try forms.resolveKey(&snapshot, try forms.resolveKey(&snapshot, names, "EmbeddedFiles"), "Names");
    try std.testing.expectEqual(@as(usize, 4), files.array.len);
    const spec = try snapshot.dereference(files.array[1]);
    try std.testing.expectEqualStrings("file.bin", (try forms.resolveKey(&snapshot, spec, "F")).string);
    const stream = try forms.resolveKey(&snapshot, try forms.resolveKey(&snapshot, spec, "EF"), "F");
    try std.testing.expectEqualStrings("text/plain", stream.get("Subtype").?.name);
    try std.testing.expectEqualSlices(u8, &.{ 0, 1, 2, 255 }, try @import("filters.zig").decode(arena.allocator(), stream));
    const params = try forms.resolveKey(&snapshot, stream, "Params");
    try std.testing.expectEqualStrings("D:20010203040506Z", (try forms.resolveKey(&snapshot, params, "CreationDate")).string);
    try std.testing.expectEqual(@as(usize, 2), (try forms.resolveKey(&snapshot, catalog, "AF")).array.len);
    const scripts = try forms.resolveKey(&snapshot, try forms.resolveKey(&snapshot, names, "JavaScript"), "Names");
    try std.testing.expectEqual(@as(usize, 4), scripts.array.len);
    const action = try snapshot.dereference(scripts.array[1]);
    try std.testing.expectEqualStrings("console.println('Hello');", try decodeText(arena.allocator(), (try forms.resolveKey(&snapshot, action, "JS")).string));
    try std.testing.expectEqual(@as(usize, 1), (try restored.formFields(arena.allocator())).len);
}

fn exerciseMetadata(allocator: Allocator) !void {
    exerciseMetadataDocument(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
}

fn exerciseMetadataDocument(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    _ = try document.insertPage(0, 300, 400);
    var arena = @import("arena.zig").Arena.init(allocator);
    defer arena.deinit();
    try std.testing.expect((try document.getMetadata(0, arena.allocator())) == null);
    var title = [_]u8{ 'T', 'e', 's', 't' };
    const before_title = document.imports.items.len;
    document.setMetadata(0, &title) catch |failure| {
        try std.testing.expectEqual(before_title, document.imports.items.len);
        return failure;
    };
    @memset(&title, 0);
    try std.testing.expectEqualStrings("Test", (try document.getMetadata(0, arena.allocator())).?);
    try document.setMetadata(1, "\xce\xa9\xf0\x9f\x93\x84");
    try document.setMetadata(6, "D:20010203040506Z");
    try document.setMetadata(7, "D:20240229102030Z");
    const before_language = document.imports.items.len;
    document.setLanguage("vi-VN") catch |failure| {
        try std.testing.expectEqual(before_language, document.imports.items.len);
        return failure;
    };
    const before_title_bar = document.imports.items.len;
    document.displayDocumentTitle() catch |failure| {
        try std.testing.expectEqual(before_title_bar, document.imports.items.len);
        return failure;
    };
    _ = try document.createFormField(.Text, "preserved");
    const bytes = try document.save(allocator);
    defer allocator.free(bytes);
    var restored = try Document.load(allocator, bytes);
    defer restored.deinit();
    try std.testing.expectEqualStrings("Test", (try restored.getMetadata(0, arena.allocator())).?);
    try std.testing.expectEqualStrings("\xce\xa9\xf0\x9f\x93\x84", (try restored.getMetadata(1, arena.allocator())).?);
    try std.testing.expectEqualStrings("D:20010203040506Z", (try restored.getMetadata(6, arena.allocator())).?);
    var snapshot = try restored.baseSnapshot(arena.allocator());
    const catalog = try snapshot.dereference(snapshot.trailer.get("Root").?);
    try std.testing.expectEqualStrings("vi-VN", (try forms.resolveKey(&snapshot, catalog, "Lang")).string);
    const preferences = try forms.resolveKey(&snapshot, catalog, "ViewerPreferences");
    try std.testing.expect((try forms.resolveKey(&snapshot, preferences, "DisplayDocTitle")).boolean);
    try std.testing.expectEqual(@as(usize, 1), (try restored.formFields(arena.allocator())).len);
}

fn exerciseFormLifecycle(allocator: Allocator) !void {
    exerciseFormLifecycleDocument(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
}

fn exerciseFormLifecycleDocument(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    const first = try document.insertPage(0, 300, 400);
    const second = try document.insertPage(1, 300, 400);
    try document.drawText(first, "Existing", .{});
    const text = try document.createFormField(.Text, "group.text");
    const layout: text_appearance.Layout = .{ .font = 4, .font_name = "Helvetica", .font_size = 12, .lines = &.{.{ .encoded = "54657874", .x = 2, .y = 10 }} };
    try document.editForm(.{ .action = .text, .reference = text, .text = "Text" });
    try document.addTextWidget(text, first, .{}, layout);
    const checkbox = try document.createFormField(.CheckBox, "group.box");
    try document.addCheckBoxWidget(checkbox, first, .{});
    try document.addCheckBoxWidget(checkbox, second, .{});
    try document.editForm(.{ .action = .checked, .reference = checkbox, .checked = true });
    const removed = try document.createFormField(.Text, "removed.child");
    try document.addTextWidget(removed, first, .{}, layout);
    try document.scaleAnnotations(first, 1.25, 0.75);
    const before_remove = document.imports.items.len;
    document.removeFormField(removed) catch |failure| {
        try std.testing.expectEqual(before_remove, document.imports.items.len);
        try std.testing.expectEqual(@as(usize, 1), document.annotation_transforms.items.len);
        return failure;
    };
    _ = try document.createFormField(.Text, "removed.child");
    try document.scaleAnnotations(first, 0.5, 2);
    try document.scaleAnnotations(second, 2, 0.5);
    const before_flatten = document.imports.items.len;
    const previous_length = document.pages.items[0].contents.items.len;
    document.flattenForm() catch |failure| {
        try std.testing.expectEqual(before_flatten, document.imports.items.len);
        try std.testing.expectEqual(previous_length, document.pages.items[0].contents.items.len);
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[1].contents.items.len);
        try std.testing.expect(document.pages.items[0].form_xobjects == null);
        try std.testing.expect(document.pages.items[1].form_xobjects == null);
        try std.testing.expectEqual(@as(usize, 2), document.annotation_transforms.items.len);
        return failure;
    };
    try std.testing.expectEqual(@as(usize, 2), document.pages.items[0].form_xobjects.?.dictionary.len);
    try std.testing.expectEqual(@as(usize, 1), document.pages.items[1].form_xobjects.?.dictionary.len);
    var arena = @import("arena.zig").Arena.init(allocator);
    defer arena.deinit();
    try std.testing.expectEqual(@as(usize, 0), (try document.formFields(arena.allocator())).len);
    _ = try document.createFormField(.Text, "new");
    const bytes = try document.save(allocator);
    defer allocator.free(bytes);
    var restored = try Document.load(allocator, bytes);
    defer restored.deinit();
    const fields = try restored.formFields(arena.allocator());
    try std.testing.expectEqual(@as(usize, 1), fields.len);
    try std.testing.expectEqualStrings("new", fields[0].name);
    try std.testing.expect(restored.source.?.entries.get(text.id) == null);
    try std.testing.expect(restored.source.?.entries.get(removed.id) == null);
}

fn exercisePushButtons(allocator: Allocator) !void {
    exercisePushButtonDocument(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
}

fn exercisePushButtonDocument(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    const page = try document.insertPage(0, 300, 400);
    const field = try document.createFormField(.Button, "button");
    const options: checkbox_appearance.Options = .{ .width = 100, .height = 50, .border_width = 2, .caption = "Text" };
    const dimensions = try document.newTextWidgetInfo(field, options);
    try std.testing.expectEqual(@as(f64, 102), dimensions.width);
    const normal: text_appearance.Layout = .{ .font = 4, .font_name = "Helvetica", .font_size = 12, .lines = &.{.{ .encoded = "54657874", .x = 2, .y = 10 }} };
    const down: text_appearance.Layout = .{ .font = 4, .font_name = "Helvetica", .font_size = 9, .lines = normal.lines };
    const layout: text_appearance.ButtonLayout = .{ .normal = normal, .down = down };
    try document.scaleAnnotations(page, 2, 2);
    document.addPushButtonWidget(field, page, options, layout) catch |failure| {
        try std.testing.expectEqual(@as(usize, 1), document.imports.items.len);
        try std.testing.expect(document.pages.items[0].reference == null);
        try std.testing.expect(document.pages.items[0].form_annots == null);
        try std.testing.expectEqual(@as(usize, 1), document.annotation_transforms.items.len);
        return failure;
    };
    var arena = @import("arena.zig").Arena.init(allocator);
    defer arena.deinit();
    const captions = try document.buttonCaptions(field, arena.allocator());
    try std.testing.expectEqualStrings("Text", captions[0].normal);
    try std.testing.expectEqualStrings("Text", captions[0].down);
    try document.editForm(.{ .action = .font_size, .reference = field, .number = 10 });
    try document.scaleAnnotations(page, 1.25, 0.75);
    document.updatePushButtonAppearances(field, &.{layout}) catch |failure| {
        try std.testing.expectEqual(@as(usize, 3), document.imports.items.len);
        try std.testing.expectEqual(@as(usize, 1), document.annotation_transforms.items.len);
        return failure;
    };
    const image = try document.embedImage("\x89\x50\x4e\x47\x0d\x0a\x1a\x0a\x00\x00\x00\x0d\x49\x48\x44\x52\x00\x00\x00\x02\x00\x00\x00\x01\x08\x06\x00\x00\x00\xf4\x22\x7f\x8a\x00\x00\x00\x11\x49\x44\x41\x54\x78\x9c\x63\xf8\xcf\xc0\xd0\xc0\xf0\x9f\xe1\x3f\x00\x0e\x7d\x03\x7e\xea\xf6\x93\xc0\x00\x00\x00\x00\x49\x45\x4e\x44\xae\x42\x60\x82", false);
    try document.scaleAnnotations(page, 0.5, 2);
    const before = document.imports.items.len;
    document.setFieldImage(field, image.id, 1) catch |failure| {
        try std.testing.expectEqual(before, document.imports.items.len);
        try std.testing.expectEqual(@as(usize, 1), document.annotation_transforms.items.len);
        return failure;
    };
    const text = try document.createFormField(.Text, "text");
    try document.editForm(.{ .action = .text, .reference = text, .text = "Value" });
    try document.addTextWidget(text, page, .{}, normal);
    try document.setFieldImage(text, image.id, 2);
    const bytes = try document.save(allocator);
    defer allocator.free(bytes);
    var restored = try Document.load(allocator, bytes);
    defer restored.deinit();
    const fields = try restored.formFields(arena.allocator());
    try std.testing.expectEqual(forms.Kind.Button, fields[0].kind);
    try std.testing.expect(!fields[0].needs_appearance);
    try std.testing.expectEqualStrings("Value", fields[1].text.?);
    try std.testing.expect(!fields[1].needs_appearance);
}

fn exerciseRadioFields(allocator: Allocator) !void {
    exerciseRadioDocument(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
}

fn exerciseRadioDocument(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    const page = try document.insertPage(0, 300, 400);
    const field = try document.createFormField(.RadioGroup, "radio");
    try document.editForm(.{ .action = .flags, .reference = field, .set = 1 << 25 });
    for ([_][]const u8{ "same", "same", "\xce\xa9\xf0\x9f\x93\x84" }) |option| {
        try document.scaleAnnotations(page, 1.25, 0.75);
        const before = document.imports.items.len;
        const old_reference = document.pages.items[0].reference;
        const old_annots = document.pages.items[0].form_annots;
        document.addRadioWidget(field, page, .{ .width = 30, .height = 40, .rotate = 90 }, option) catch |failure| {
            try std.testing.expectEqual(before, document.imports.items.len);
            try std.testing.expectEqual(old_reference, document.pages.items[0].reference);
            try std.testing.expectEqual(old_annots != null, document.pages.items[0].form_annots != null);
            try std.testing.expectEqual(@as(usize, 1), document.annotation_transforms.items.len);
            return failure;
        };
    }
    const edits = [_]forms.Edit{
        .{ .action = .radio_select, .reference = field, .text = "\xce\xa9\xf0\x9f\x93\x84" },
        .{ .action = .radio_clear, .reference = field },
        .{ .action = .radio_select, .reference = field, .text = "same" },
    };
    for (edits) |edit| {
        const before = document.imports.items.len;
        document.editForm(edit) catch |failure| {
            try std.testing.expectEqual(before, document.imports.items.len);
            return failure;
        };
    }
    try document.scaleAnnotations(page, 0.5, 2);
    const before = document.imports.items.len;
    document.updateRadioAppearances(field) catch |failure| {
        try std.testing.expectEqual(before, document.imports.items.len);
        try std.testing.expectEqual(@as(usize, 1), document.annotation_transforms.items.len);
        return failure;
    };
    const bytes = try document.save(allocator);
    defer allocator.free(bytes);
    var restored = try Document.load(allocator, bytes);
    defer restored.deinit();
    var arena = @import("arena.zig").Arena.init(allocator);
    defer arena.deinit();
    const fields = try restored.formFields(arena.allocator());
    try std.testing.expectEqual(@as(usize, 3), fields[0].options.len);
    try std.testing.expectEqualStrings("\xce\xa9\xf0\x9f\x93\x84", fields[0].options[2]);
    try std.testing.expectEqualStrings("same", fields[0].selected[0]);
    try std.testing.expect(!fields[0].needs_appearance);
}

fn exerciseChoiceFields(allocator: Allocator) !void {
    exerciseChoiceDocument(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
}

fn exerciseChoiceDocument(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    const page = try document.insertPage(0, 300, 400);
    const field = try document.createFormField(.OptionList, "list");
    const edits = [_]forms.Edit{
        .{ .action = .choice_options, .reference = field, .strings = &.{ "one", "two", "\xce\xa9" } },
        .{ .action = .choice_add, .reference = field, .strings = &.{"extra"} },
        .{ .action = .choice_select, .reference = field, .strings = &.{ "two", "one" } },
        .{ .action = .choice_select, .reference = field, .strings = &.{"extra"}, .merge = true },
        .{ .action = .choice_clear, .reference = field },
        .{ .action = .choice_select, .reference = field, .strings = &.{ "one", "two" } },
    };
    for (edits) |edit| {
        const before = document.imports.items.len;
        document.editForm(edit) catch |failure| {
            try std.testing.expectEqual(before, document.imports.items.len);
            return failure;
        };
    }
    const layout: text_appearance.Layout = .{
        .font = 4,
        .font_name = "Helvetica",
        .font_size = 12,
        .line_height = 14,
        .lines = &.{.{ .encoded = "6F6E65", .x = 2, .y = 30, .height = 12, .selected = true }},
    };
    try document.addTextWidget(field, page, .{}, layout);
    try document.editForm(.{ .action = .font_size, .reference = field, .number = 10 });
    try document.scaleAnnotations(page, 2, 0.5);
    const before = document.imports.items.len;
    document.updateTextAppearances(field, &.{layout}) catch |failure| {
        try std.testing.expectEqual(before, document.imports.items.len);
        try std.testing.expectEqual(@as(usize, 1), document.annotation_transforms.items.len);
        return failure;
    };
    const bytes = try document.save(allocator);
    defer allocator.free(bytes);
    var restored = try Document.load(allocator, bytes);
    defer restored.deinit();
    var arena = @import("arena.zig").Arena.init(allocator);
    defer arena.deinit();
    const fields = try restored.formFields(arena.allocator());
    try std.testing.expectEqual(@as(usize, 4), fields[0].options.len);
    try std.testing.expectEqualStrings("\xce\xa9", fields[0].options[2]);
    try std.testing.expectEqual(@as(usize, 2), fields[0].selected.len);
    try std.testing.expectEqualStrings("one", fields[0].selected[0]);
    try std.testing.expectEqualStrings("two", fields[0].selected[1]);
    try std.testing.expect(!fields[0].needs_appearance);
}

fn exerciseTextWidgets(allocator: Allocator) !void {
    exerciseTextWidgetDocument(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
}

fn exerciseTextWidgetDocument(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    const page = try document.insertPage(0, 300, 400);
    const field = try document.createFormField(.Text, "text");
    try document.editForm(.{ .action = .text, .reference = field, .text = "Text" });
    const dimensions = try document.newTextWidgetInfo(field, .{});
    try std.testing.expectEqual(@as(f64, 51), dimensions.width);
    const layout: text_appearance.Layout = .{ .font = 4, .font_name = "Helvetica", .font_size = 12, .lines = &.{.{ .encoded = "54657874", .x = 2, .y = 5 }} };
    try document.scaleAnnotations(page, 2, 2);
    document.addTextWidget(field, page, .{}, layout) catch |failure| {
        try std.testing.expectEqual(@as(usize, 2), document.imports.items.len);
        try std.testing.expectEqual(@as(usize, 1), document.annotation_transforms.items.len);
        try std.testing.expect(document.pages.items[0].reference == null);
        try std.testing.expect(document.pages.items[0].form_annots == null);
        return failure;
    };
    try document.editForm(.{ .action = .font_size, .reference = field, .number = 10 });
    try document.scaleAnnotations(page, 1.5, 0.5);
    const infos = try document.textWidgetInfos(field, allocator);
    defer allocator.free(infos);
    try std.testing.expectEqual(@as(f64, 76.5), infos[0].width);
    document.updateTextAppearances(field, &.{layout}) catch |failure| {
        try std.testing.expectEqual(@as(usize, 4), document.imports.items.len);
        try std.testing.expectEqual(@as(usize, 1), document.annotation_transforms.items.len);
        return failure;
    };
    try std.testing.expectEqual(@as(usize, 0), document.annotation_transforms.items.len);
    const output = try document.save(allocator);
    defer allocator.free(output);
    var restored = try Document.load(allocator, output);
    defer restored.deinit();
    var arena = @import("arena.zig").Arena.init(allocator);
    defer arena.deinit();
    const fields = try restored.formFields(arena.allocator());
    try std.testing.expectEqualStrings("Text", fields[0].text.?);
    try std.testing.expectEqual(@as(u32, 1), fields[0].widget_count);
    try std.testing.expect(!fields[0].needs_appearance);
}

/// Counts the most bytes held at once.
const PeakAllocator = struct {
    child: Allocator,
    held: usize = 0,
    peak: usize = 0,

    fn allocator(self: *PeakAllocator) Allocator {
        return .{ .ptr = self, .vtable = &.{ .alloc = alloc, .resize = resize, .remap = remap, .free = free } };
    }

    fn grew(self: *PeakAllocator, old: usize, new: usize) void {
        self.held = self.held - old + new;
        self.peak = @max(self.peak, self.held);
    }

    fn alloc(context: *anyopaque, length: usize, alignment: std.mem.Alignment, return_address: usize) ?[*]u8 {
        const self: *PeakAllocator = @ptrCast(@alignCast(context));
        const memory = self.child.rawAlloc(length, alignment, return_address) orelse return null;
        self.grew(0, length);
        return memory;
    }

    fn resize(context: *anyopaque, memory: []u8, alignment: std.mem.Alignment, length: usize, return_address: usize) bool {
        const self: *PeakAllocator = @ptrCast(@alignCast(context));
        if (!self.child.rawResize(memory, alignment, length, return_address)) return false;
        self.grew(memory.len, length);
        return true;
    }

    fn remap(context: *anyopaque, memory: []u8, alignment: std.mem.Alignment, length: usize, return_address: usize) ?[*]u8 {
        const self: *PeakAllocator = @ptrCast(@alignCast(context));
        const moved = self.child.rawRemap(memory, alignment, length, return_address) orelse return null;
        self.grew(memory.len, length);
        return moved;
    }

    fn free(context: *anyopaque, memory: []u8, alignment: std.mem.Alignment, return_address: usize) void {
        const self: *PeakAllocator = @ptrCast(@alignCast(context));
        self.child.rawFree(memory, alignment, return_address);
        self.grew(memory.len, 0);
    }
};

test "saving with object streams frees each stream's workspace, and so does reading them back" {
    // 2000 pages: some 40 object streams written, then read back. Each
    // stream's compressor state (some 400 KB) and each decoded stream's
    // intermediate buffers used to stay until the save returned, or for
    // as long as the document lived.
    var document = Document.init(std.testing.allocator);
    defer document.deinit();
    for (0..2000) |index| _ = try document.insertPage(@intCast(index), 300, 400);
    var counting: PeakAllocator = .{ .child = std.testing.allocator };
    const saved = try document.saveWithOptions(counting.allocator(), .{ .format = .object_streams });
    defer counting.allocator().free(saved);
    // About 5 MB here; 16 MB when every stream's workspace stayed.
    try std.testing.expect(counting.peak < 8 * 1024 * 1024);

    var reading: PeakAllocator = .{ .child = std.testing.allocator };
    var loaded = try Document.load(reading.allocator(), saved);
    defer loaded.deinit();
    const again = try loaded.saveWithOptions(reading.allocator(), .{ .format = .object_streams });
    defer reading.allocator().free(again);
    // About 11 MB here; 22 MB before.
    try std.testing.expect(reading.peak < 15 * 1024 * 1024);
}

test "checkbox insertion does not retain compression workspace buffers" {
    var tracking = std.testing.FailingAllocator.init(std.testing.allocator, .{ .resize_fail_index = 0 });
    var document = Document.init(tracking.allocator());
    defer document.deinit();
    const page = try document.insertPage(0, 300, 400);
    const field = try document.createFormField(.CheckBox, "box");
    const before = tracking.allocated_bytes - tracking.freed_bytes;
    try document.addCheckBoxWidget(field, page, .{});
    const retained = tracking.allocated_bytes - tracking.freed_bytes - before;
    try std.testing.expect(retained < 256 * 1024);
}

fn exerciseCheckBoxCreation(allocator: Allocator) !void {
    exerciseCheckBoxDocument(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
}

fn exerciseCheckBoxDocument(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    const page_id = try document.insertPage(0, 300, 400);
    const checkbox = document.createFormField(.CheckBox, "section.approve") catch |failure| {
        try std.testing.expectEqual(@as(usize, 0), document.imports.items.len);
        return failure;
    };
    const text = try document.createFormField(.Text, "section.name");
    try document.editForm(.{ .action = .text, .reference = text, .text = "Native" });
    try document.scaleAnnotations(page_id, 2, 2);
    document.addCheckBoxWidget(checkbox, page_id, .{ .x = 30, .y = 50, .width = 25, .height = 35, .rotate = 90 }) catch |failure| {
        try std.testing.expectEqual(@as(usize, 3), document.imports.items.len);
        try std.testing.expectEqual(@as(usize, 1), document.annotation_transforms.items.len);
        try std.testing.expect(document.pages.items[0].reference == null);
        try std.testing.expect(document.pages.items[0].form_annots == null);
        return failure;
    };
    try document.editForm(.{ .action = .checked, .reference = checkbox, .checked = true });
    try document.scaleAnnotations(page_id, 1.5, 0.5);
    document.updateCheckBoxAppearances(checkbox) catch |failure| {
        try std.testing.expectEqual(@as(usize, 5), document.imports.items.len);
        try std.testing.expectEqual(@as(usize, 1), document.annotation_transforms.items.len);
        return failure;
    };
    try std.testing.expectEqual(@as(usize, 0), document.annotation_transforms.items.len);
    var arena = @import("arena.zig").Arena.init(allocator);
    defer arena.deinit();
    const fields = try document.formFields(arena.allocator());
    try std.testing.expect(fields[0].checked);
    try std.testing.expect(!fields[0].needs_appearance);
    const bytes = try document.save(allocator);
    defer allocator.free(bytes);
    var restored = try Document.load(allocator, bytes);
    defer restored.deinit();
    const restored_fields = try restored.formFields(arena.allocator());
    try std.testing.expectEqual(@as(usize, 2), restored_fields.len);
    try std.testing.expect(restored_fields[0].checked);
    try std.testing.expectEqual(@as(u32, 1), restored_fields[0].widget_count);
}

fn exerciseForms(allocator: Allocator, fixture: []const u8) !void {
    exerciseFormDocument(allocator, fixture) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
}

fn exerciseFormDocument(allocator: Allocator, fixture: []const u8) !void {
    var document = try Document.load(allocator, fixture);
    defer document.deinit();
    var arena = @import("arena.zig").Arena.init(allocator);
    defer arena.deinit();
    const fields = try document.formFields(arena.allocator());
    try std.testing.expectEqual(@as(usize, 2), fields.len);
    try std.testing.expectEqualStrings("person.name", fields[0].name);
    try std.testing.expectEqual(@as(u32, 3), fields[0].flags);
    document.editForm(.{ .action = .text, .reference = fields[0].reference, .text = "\xce\xa9\xf0\x9f\x93\x84" }) catch |failure| {
        try std.testing.expectEqual(@as(usize, 0), document.imports.items.len);
        return failure;
    };
    document.editForm(.{ .action = .max_length, .reference = fields[0].reference, .number = 3 }) catch |failure| {
        try std.testing.expectEqual(@as(usize, 1), document.imports.items.len);
        return failure;
    };
    document.editForm(.{ .action = .checked, .reference = fields[1].reference, .checked = true }) catch |failure| {
        try std.testing.expectEqual(@as(usize, 2), document.imports.items.len);
        return failure;
    };
    const updated = try document.formFields(arena.allocator());
    try std.testing.expectEqualStrings("\xce\xa9\xf0\x9f\x93\x84", updated[0].text.?);
    try std.testing.expect(updated[1].checked);
    const output = try document.save(allocator);
    defer allocator.free(output);
    var restored = try Document.load(allocator, output);
    defer restored.deinit();
    const values = try restored.formFields(arena.allocator());
    try std.testing.expectEqualStrings(updated[0].text.?, values[0].text.?);
    try std.testing.expect(values[1].checked);
}

fn exerciseFontAliases(allocator: Allocator) !void {
    exerciseFontAliasDocument(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
}

fn exerciseFontAliasDocument(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    const page = try document.insertPage(0, 300, 400);
    var name = [_]u8{ 'A', 'l', 'i', 'a', 's' };
    const id = document.embedStandardFont(4, &name) catch |failure| {
        try std.testing.expectEqual(@as(usize, 0), document.aliases.items.len);
        return failure;
    };
    @memset(&name, 0);
    try std.testing.expectEqualStrings("Alias", document.aliases.items[0].name);
    document.drawText(page, "Alias AV", .{ .font = id, .opacity = 0.5 }) catch |failure| {
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].contents.items.len);
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].states.items.len);
        return failure;
    };
    const custom = try document.embedCustomFont("font", test_custom_info, &test_custom_glyphs);
    try document.drawGlyphLines(page, &.{&.{1}}, .{ .font = custom });
    const output = try document.save(allocator);
    defer allocator.free(output);
    var loaded = try Document.load(allocator, output);
    defer loaded.deinit();
    const symbol = try loaded.embedStandardFont(12, "Symbol Alias");
    try loaded.drawText(0, "\xce\xb1", .{ .font = symbol });
    const rewritten = try loaded.save(allocator);
    defer allocator.free(rewritten);
    try std.testing.expectEqual(@as(usize, 1), loaded.pages.items.len);
}

fn exerciseCustomFonts(allocator: Allocator) !void {
    exerciseCustomFontDocument(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
}

fn exerciseCustomFontDocument(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    const page = try document.insertPage(0, 300, 400);
    const id = document.embedCustomFont("font", test_custom_info, &test_custom_glyphs) catch |failure| {
        try std.testing.expectEqual(@as(usize, 0), document.custom.items.len);
        return failure;
    };
    document.updateCustomFont(id, "replacement", &test_custom_glyphs) catch |failure| {
        try std.testing.expectEqualStrings("font", (try document.customFont(id)).data);
        return failure;
    };
    document.drawGlyphLines(page, &.{ &.{ 1, 3, 4 }, &.{1} }, .{ .font = id, .opacity = 0.5, .rotate = 0.2 }) catch |failure| {
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].contents.items.len);
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].states.items.len);
        return failure;
    };
    const saved = try document.save(allocator);
    defer allocator.free(saved);
    var loaded = try Document.load(allocator, saved);
    defer loaded.deinit();
    try std.testing.expectEqual(@as(usize, 1), loaded.pages.items.len);
}

test "embedded pages stage imports and freezing atomically under allocation failure" {
    var donor = Document.init(std.testing.allocator);
    defer donor.deinit();
    const id = try donor.insertPage(0, 200, 150);
    try donor.drawText(id, "Embedded allocation test", .{});
    try checkAllocationFailures(exerciseEmbedding, .{&donor});
}

fn exerciseEmbedding(allocator: Allocator, donor: *Document) !void {
    exerciseEmbeddedDocument(allocator, donor) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
}

fn exerciseEmbeddedDocument(allocator: Allocator, donor: *Document) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    const page = try document.insertPage(0, 300, 400);
    const embedded = document.embedPages(donor, &.{ .{ .page = 0 }, .{ .page = 0, .bounding_box = .{ .left = 10, .bottom = 20, .right = 100, .top = 120 } } }, allocator) catch |failure| {
        try std.testing.expectEqual(@as(usize, 0), document.imports.items.len);
        try std.testing.expectEqual(@as(usize, 0), document.embedded.items.len);
        return failure;
    };
    defer allocator.free(embedded);
    document.drawPage(page, embedded[0].id, .{ .width = 0.5, .height = 0.5, .opacity = 0.7, .rotate = 0.2 }) catch |failure| {
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].embedded_ids.items.len);
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].states.items.len);
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].contents.items.len);
        return failure;
    };
    const same_document = try document.embedPages(&document, &.{.{ .page = page }}, allocator);
    defer allocator.free(same_document);
    document.freezeEmbedded(null) catch |failure| {
        try std.testing.expectEqual(@as(usize, 2), document.imports.items.len);
        for (document.embedded.items) |definition| try std.testing.expect(definition.frozen == null);
        return failure;
    };
    try document.drawPage(page, same_document[0].id, .{});
    const output = try document.save(allocator);
    defer allocator.free(output);
    var loaded = try Document.load(allocator, output);
    defer loaded.deinit();
    try std.testing.expectEqual(@as(usize, 1), loaded.pages.items.len);
}

test "embedded imported pages own resources after donor destruction" {
    var document = Document.init(std.testing.allocator);
    defer document.deinit();
    const page = try document.insertPage(0, 300, 400);
    {
        var donor = Document.init(std.testing.allocator);
        defer donor.deinit();
        const source_page = try donor.insertPage(0, 200, 150);
        try donor.drawText(source_page, "Owned embedded page", .{});
        const embedded = try document.embedPages(&donor, &.{.{ .page = source_page }}, std.testing.allocator);
        defer std.testing.allocator.free(embedded);
        try document.drawPage(page, embedded[0].id, .{});
    }
    try document.freezeEmbedded(null);
    const bytes = try document.save(std.testing.allocator);
    defer std.testing.allocator.free(bytes);
    var loaded = try Document.load(std.testing.allocator, bytes);
    defer loaded.deinit();
    try std.testing.expectEqual(@as(usize, 1), loaded.pages.items.len);
}

fn exerciseImages(allocator: Allocator) !void {
    const bytes = "\x89\x50\x4e\x47\x0d\x0a\x1a\x0a\x00\x00\x00\x0d\x49\x48\x44\x52\x00\x00\x00\x02\x00\x00\x00\x01\x08\x06\x00\x00\x00\xf4\x22\x7f\x8a\x00\x00\x00\x11\x49\x44\x41\x54\x78\x9c\x63\xf8\xcf\xc0\xd0\xc0\xf0\x9f\xe1\x3f\x00\x0e\x7d\x03\x7e\xea\xf6\x93\xc0\x00\x00\x00\x00\x49\x45\x4e\x44\xae\x42\x60\x82";
    var document = Document.init(allocator);
    defer document.deinit();
    const id = try document.insertPage(0, 300, 400);
    const image = document.embedImage(bytes, false) catch |failure| {
        try std.testing.expectEqual(@as(usize, 0), document.images.items.len);
        return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    };
    try std.testing.expectEqual(@as(u32, 2), image.width);
    try std.testing.expect(document.images.items[0].alpha != null);
    document.drawImage(id, image.id, .{ .opacity = 0.5, .rotate = 0.2, .width = 100, .height = 50 }) catch |failure| {
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].contents.items.len);
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].states.items.len);
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].image_ids.items.len);
        return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    };
    try std.testing.expectEqual(@as(usize, 1), document.pages.items[0].image_ids.items.len);
    const output = document.save(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer allocator.free(output);
    var loaded = Document.load(allocator, output) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer loaded.deinit();
    try std.testing.expectEqual(@as(usize, 1), loaded.pages.items.len);
}

fn exerciseContentTransforms(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    const id = try document.insertPage(0, 300, 400);
    document.transformContent(id, 10, 20, true) catch |failure| {
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].transforms.items.len);
        return failure;
    };
    document.resetPosition(id) catch |failure| {
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].boundaries.items.len);
        return failure;
    };
    document.drawRectangle(id, .{}) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    try document.transformContent(id, 2, 3, false);
    const output = document.save(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer allocator.free(output);
    var loaded = Document.load(allocator, output) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer loaded.deinit();
    try std.testing.expectEqual(@as(usize, 1), loaded.pages.items.len);
}

test "page scaling stages annotation graph changes atomically under allocation failure" {
    var original = Document.init(std.testing.allocator);
    defer original.deinit();
    _ = try original.insertPage(0, 300, 400);
    const initial = try original.save(std.testing.allocator);
    defer std.testing.allocator.free(initial);
    var loaded = try Document.load(std.testing.allocator, initial);
    defer loaded.deinit();
    var arena = @import("arena.zig").Arena.init(std.testing.allocator);
    defer arena.deinit();
    const temporary = arena.allocator();
    var graph = try loaded.baseSnapshot(temporary);
    const coordinates = [_]parser.Object{ .{ .integer = 1 }, .{ .integer = 2 }, .{ .integer = 3 }, .{ .integer = 4 } };
    const rectangle = try graph.add(.{ .array = try temporary.dupe(parser.Object, &coordinates) });
    const annotation = try graph.add(try makeDictionary(temporary, &.{
        .{ .key = "Type", .value = .{ .name = "Annot" } },
        .{ .key = "Rect", .value = rectangle },
    }));
    const page_reference = loaded.pages.items[0].reference.?;
    var page_dictionary = try graph.dereference(.{ .reference = page_reference });
    page_dictionary = try parser.put(temporary, page_dictionary, "Annots", .{ .array = try temporary.dupe(parser.Object, &.{annotation}) });
    try graph.replace(page_reference, page_dictionary);
    const fixture = try graph.save(std.testing.allocator);
    defer std.testing.allocator.free(fixture);
    try checkAllocationFailures(exercisePageScaling, .{fixture});
}

fn exercisePageScaling(allocator: Allocator, bytes: []const u8) !void {
    var document = Document.load(allocator, bytes) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer document.deinit();
    try document.setBox(0, 1, .{ .x = 0, .y = 0, .width = 300, .height = 400 });
    document.scalePage(0, 2, 0.5) catch |failure| {
        try std.testing.expectEqual(@as(f64, 300), document.pages.items[0].size.width);
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].transforms.items.len);
        try std.testing.expectEqual(@as(usize, 0), document.annotation_transforms.items.len);
        return failure;
    };
    try document.scaleAnnotations(0, 0.5, 2);
    const output = document.save(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer allocator.free(output);
    var loaded = Document.load(allocator, output) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer loaded.deinit();
    try std.testing.expectEqual(@as(f64, 600), loaded.pages.items[0].size.width);
    try std.testing.expectEqual(@as(f64, 200), (try loaded.getBox(0, 1)).height);
}

fn exerciseOperators(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    const id = try document.insertPage(0, 300, 400);
    try document.pushOperators(id, "q\n");
    var payload: [512]u8 = undefined;
    @memset(&payload, ' ');
    @memcpy(payload[payload.len - 2 ..], "Q\n");
    document.pushOperators(id, &payload) catch |failure| {
        try std.testing.expectEqualStrings("q\n", document.pages.items[0].contents.items);
        return failure;
    };
    const bytes = document.save(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer allocator.free(bytes);
    var loaded = Document.load(allocator, bytes) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer loaded.deinit();
    try std.testing.expectEqual(@as(usize, 1), loaded.pages.items.len);
}

fn exerciseSvg(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    const id = try document.insertPage(0, 300, 400);
    document.drawSvgPath(id, "M0 0 C10 20 30 40 50 20 S70 0 80 20 A30 40 35 1 0 120 60 Z", .{
        .x = 20,
        .y = 200,
        .rotate = 0.2,
        .border_width = 2,
        .color = .{ .space = .cmyk, .magenta = 1 },
        .opacity = 0.5,
        .border_opacity = 0.3,
    }, 1.5) catch |failure| {
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].contents.items.len);
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].states.items.len);
        return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    };
    const bytes = document.save(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer allocator.free(bytes);
    var loaded = Document.load(allocator, bytes) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer loaded.deinit();
    try std.testing.expectEqual(@as(usize, 1), loaded.pages.items.len);
}

fn exerciseGraphics(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    const id = try document.insertPage(0, 300, 400);
    const options = RectangleOptions{
        .opacity = 0.5,
        .border_opacity = 0.3,
        .blend_mode = .Multiply,
        .rotate = std.math.pi / 4.0,
        .color = .{ .space = .gray, .gray = 0.5 },
        .border_color = .{ .space = .cmyk, .cyan = 1 },
        .border_width = 2,
        .border_dash_array = &.{ 3, 2 },
    };
    document.drawRectangle(id, options) catch |failure| {
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].contents.items.len);
        try std.testing.expectEqual(@as(usize, 0), document.pages.items[0].states.items.len);
        return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    };
    const previous_length = document.pages.items[0].contents.items.len;
    document.drawEllipse(id, options) catch |failure| {
        try std.testing.expectEqual(previous_length, document.pages.items[0].contents.items.len);
        try std.testing.expectEqual(@as(usize, 1), document.pages.items[0].states.items.len);
        return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    };
    try std.testing.expectEqual(@as(usize, 1), document.pages.items[0].states.items.len);
    document.drawText(id, "Rotated text", .{ .rotate = std.math.pi / 2.0, .opacity = 0.7 }) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    document.drawLine(id, .{ .start = .{ .x = 0, .y = 0 }, .end = .{ .x = 100, .y = 100 }, .opacity = 0.4 }) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    const output = document.save(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer allocator.free(output);
    var reopened = Document.load(allocator, output) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer reopened.deinit();
    try std.testing.expectEqual(@as(usize, 1), reopened.pages.items.len);
}

fn exerciseLoad(allocator: Allocator, bytes: []const u8) !void {
    var document = Document.load(allocator, bytes) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer document.deinit();
    document.drawText(0, "Overlay", .{}) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    const saved = document.save(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer allocator.free(saved);
    try std.testing.expectEqual(@as(usize, 1), document.pages.items.len);
}

fn exerciseDocument(allocator: Allocator) !void {
    var document = Document.init(allocator);
    defer document.deinit();
    const page = try document.insertPage(0, 595.28, 841.89);
    try document.setMetadata(0, "T\xc3\xaan \xf0\x9f\x93\x84");
    document.drawText(page, "hello", .{}) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    document.drawRectangle(page, .{}) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    document.drawLine(page, .{ .start = .{ .x = 0, .y = 0 }, .end = .{ .x = 10, .y = 20 } }) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    const bytes = document.save(allocator) catch |failure| return if (failure == error.WriteFailed) error.OutOfMemory else failure;
    defer allocator.free(bytes);
    try std.testing.expect(std.mem.startsWith(u8, bytes, "%PDF-1.7"));
}
