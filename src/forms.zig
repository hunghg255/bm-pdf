const std = @import("std");
const parser = @import("parser.zig");
const Allocator = std.mem.Allocator;
const Object = parser.Object;
pub const Decoder = *const fn (Allocator, []const u8) anyerror![]u8;
pub const Kind = enum { Text, CheckBox, RadioGroup, Dropdown, OptionList, Button, Signature };
pub const Field = struct {
    reference: parser.Ref,
    name: []const u8,
    kind: Kind,
    flags: u32,
    text: ?[]const u8 = null,
    max_length: ?f64 = null,
    alignment: f64 = 0,
    checked: bool = false,
    options: []const []const u8 = &.{},
    selected: []const []const u8 = &.{},
    widget_count: u32 = 0,
    needs_appearance: bool = false,
};
pub const Edit = struct {
    action: enum { ensure, delete_xfa, text, flags, checked, max_length, alignment, font_size, choice_options, choice_add, choice_select, choice_clear, radio_select, radio_clear },
    reference: parser.Ref = .{ .id = 0 },
    text: ?[]const u8 = null,
    number: ?f64 = null,
    clear: u32 = 0,
    set: u32 = 0,
    checked: bool = false,
    strings: []const []const u8 = &.{},
    merge: bool = false,
};

pub fn isTextual(kind: ?Kind) bool {
    return kind == .Text or kind == .Dropdown or kind == .OptionList or kind == .Button;
}

fn nameText(allocator: Allocator, bytes: []const u8) ![]const u8 {
    var output: std.Io.Writer.Allocating = .init(allocator);
    errdefer output.deinit();
    for (bytes) |byte| {
        var buffer: [4]u8 = undefined;
        const length = try std.unicode.utf8Encode(byte, &buffer);
        try output.writer.writeAll(buffer[0..length]);
    }
    return output.toOwnedSlice();
}

fn radioExports(snapshot: *parser.Snapshot, field: Object) !?[]const Object {
    const raw = try resolveKey(snapshot, field, "Opt");
    if (raw == .null) return null;
    if (raw == .string) return try snapshot.allocator.dupe(Object, &.{raw});
    if (raw != .array) return error.InvalidRadioOptions;
    var values: std.ArrayList(Object) = .empty;
    for (raw.array) |item| {
        const value = try snapshot.dereference(item);
        if (value == .string) try values.append(snapshot.allocator, value);
    }
    return try values.toOwnedSlice(snapshot.allocator);
}

fn radioOnValues(snapshot: *parser.Snapshot, reference: Object) ![]const []const u8 {
    var output: std.ArrayList([]const u8) = .empty;
    for (try widgets(snapshot, reference)) |widget| if (try onValue(snapshot, widget)) |value| try output.append(snapshot.allocator, value);
    return output.toOwnedSlice(snapshot.allocator);
}

pub fn addRadioOption(snapshot: *parser.Snapshot, field_ref: parser.Ref, text: []const u8, decode: Decoder) ![]const u8 {
    const allocator = snapshot.allocator;
    const reference = Object{ .reference = field_ref };
    const field = try snapshot.dereference(reference);
    if (try kindOf(snapshot, field_ref) != .RadioGroup) return error.UnexpectedFieldType;
    const exports = (try radioExports(snapshot, field)) orelse &.{};
    const children = try widgets(snapshot, reference);
    const normalized = try allocator.alloc(Object, children.len + 1);
    var index = children.len;
    const reuse = try fieldFlags(snapshot, reference) & (1 << 25) != 0;
    for (children, normalized[0..children.len], 0..) |widget, *value, position| {
        value.* = if (position < exports.len) exports[position] else try unicode(allocator, try nameText(allocator, (try onValue(snapshot, widget)) orelse ""));
        if (reuse and std.mem.eql(u8, text, try decode(allocator, value.string))) index = position;
    }
    normalized[children.len] = try unicode(allocator, text);
    try snapshot.replace(field_ref, try parser.put(allocator, field, "Opt", .{ .array = normalized }));
    return std.fmt.allocPrint(allocator, "{d}", .{index});
}

fn selectedRadioValue(snapshot: *parser.Snapshot, field: Object, reference: Object, text: []const u8, decode: Decoder) ![]const u8 {
    const on_values = try radioOnValues(snapshot, reference);
    var result: ?[]const u8 = null;
    if (try radioExports(snapshot, field)) |exports| {
        for (exports, 0..) |value, index| if (std.mem.eql(u8, text, try decode(snapshot.allocator, value.string))) {
            if (index >= on_values.len) return error.InvalidRadioValue;
            result = on_values[index];
        };
    } else for (on_values) |value| {
        if (std.mem.eql(u8, text, try nameText(snapshot.allocator, value))) result = value;
    }
    return result orelse error.InvalidRadioValue;
}

const Choice = struct { value: Object, display: Object };

fn choiceOptions(snapshot: *parser.Snapshot, field: Object) ![]const Choice {
    const raw = try resolveKey(snapshot, field, "Opt");
    if (raw == .string) return snapshot.allocator.dupe(Choice, &.{.{ .value = raw, .display = raw }});
    var output: std.ArrayList(Choice) = .empty;
    if (raw == .array) for (raw.array) |item| {
        const option = try snapshot.dereference(item);
        if (option == .string) try output.append(snapshot.allocator, .{ .value = option, .display = option }) else if (option == .array and option.array.len > 0) {
            const first = try snapshot.dereference(option.array[0]);
            const second = if (option.array.len > 1) try snapshot.dereference(option.array[1]) else Object.null;
            if (first != .string or (second != .null and second != .string)) return error.InvalidChoiceOption;
            try output.append(snapshot.allocator, .{ .value = first, .display = if (second == .null) first else second });
        }
    };
    return output.toOwnedSlice(snapshot.allocator);
}

fn choiceValues(snapshot: *parser.Snapshot, reference: Object) ![]const Object {
    const raw = try inherit(snapshot, reference, "V");
    if (raw == .string) return snapshot.allocator.dupe(Object, &.{raw});
    var output: std.ArrayList(Object) = .empty;
    if (raw == .array) for (raw.array) |item| {
        const value = try snapshot.dereference(item);
        if (value == .string) try output.append(snapshot.allocator, value);
    };
    return output.toOwnedSlice(snapshot.allocator);
}

fn indexLess(_: void, left: i64, right: i64) bool {
    var left_buffer: [24]u8 = undefined;
    var right_buffer: [24]u8 = undefined;
    const left_text = std.fmt.bufPrint(&left_buffer, "{d}", .{left}) catch unreachable;
    const right_text = std.fmt.bufPrint(&right_buffer, "{d}", .{right}) catch unreachable;
    return std.mem.order(u8, left_text, right_text) == .lt;
}

fn editChoice(snapshot: *parser.Snapshot, field: Object, reference: Object, kind: Kind, edit: Edit, decode: Decoder) !Object {
    const allocator = snapshot.allocator;
    if (kind != .Dropdown and kind != .OptionList) return error.UnexpectedFieldType;
    if (edit.action == .choice_clear) return parser.omit(allocator, field, &.{ "V", "I" });
    const options = if (edit.action == .choice_options) &.{} else try choiceOptions(snapshot, field);
    if (edit.action == .choice_options or edit.action == .choice_add) {
        const existing = if (edit.action == .choice_add) options else &.{};
        const updated = try allocator.alloc(Object, existing.len + edit.strings.len);
        for (existing, updated[0..existing.len]) |option, *target| target.* = .{ .array = try allocator.dupe(Object, &.{ option.value, option.display }) };
        for (edit.strings, updated[existing.len..]) |text, *target| {
            const value = try unicode(allocator, text);
            target.* = .{ .array = try allocator.dupe(Object, &.{ value, value }) };
        }
        return parser.put(allocator, field, "Opt", .{ .array = updated });
    }
    var updated = field;
    var flags = try fieldFlags(snapshot, reference);
    const labels = try allocator.alloc([]const u8, options.len);
    for (options, labels) |option, *label| label.* = try decode(allocator, option.display.string);
    for (edit.strings) |text| {
        var found = false;
        for (labels) |label| if (std.mem.eql(u8, label, text)) {
            found = true;
            break;
        };
        if (!found) {
            if (kind == .OptionList) return error.InvalidChoiceValue;
            if (text.len > 0) flags |= 1 << 18;
            break;
        }
    }
    if (edit.strings.len > 1 or (edit.strings.len == 1 and edit.merge)) flags |= 1 << 21;
    const previous = if (edit.merge) try choiceValues(snapshot, reference) else &.{};
    const values = try allocator.alloc(Object, previous.len + edit.strings.len);
    @memcpy(values[0..previous.len], previous);
    for (edit.strings, values[previous.len..]) |text, *value| value.* = try unicode(allocator, text);
    const indices = try allocator.alloc(i64, values.len);
    for (values, indices) |value, *index| {
        const text = try decode(allocator, value.string);
        index.* = -1;
        for (labels, 0..) |label, position| if (std.mem.eql(u8, text, label)) {
            index.* = @intCast(position);
            break;
        };
        if (kind == .Dropdown and flags & (1 << 18) == 0 and index.* == -1) return error.InvalidChoiceValue;
    }
    if (values.len > 1 and flags & (1 << 21) == 0) return error.MultiSelectValue;
    updated = if (values.len == 0) try parser.omit(allocator, updated, &.{"V"}) else try parser.put(allocator, updated, "V", if (values.len == 1) values[0] else .{ .array = values });
    if (values.len > 1) {
        std.sort.heap(i64, indices, {}, indexLess);
        const selection = try allocator.alloc(Object, indices.len);
        for (indices, selection) |index, *value| value.* = .{ .integer = index };
        updated = try parser.put(allocator, updated, "I", .{ .array = selection });
    } else updated = try parser.omit(allocator, updated, &.{"I"});
    if (flags != try fieldFlags(snapshot, reference)) updated = try parser.put(allocator, updated, "Ff", .{ .integer = flags });
    return updated;
}

pub fn resolveKey(snapshot: *parser.Snapshot, dictionary: Object, key: []const u8) !Object {
    return snapshot.dereference(dictionary.get(key) orelse .null);
}

threadlocal var inherit_seen: [128]parser.Ref = undefined;

fn inherit(snapshot: *parser.Snapshot, raw: Object, key: []const u8) !Object {
    var current = raw;
    // Not a local: safe builds would fill its 1 KiB on every call.
    const seen = &inherit_seen;
    var count: usize = 0;
    var depth: usize = 0;
    while (true) {
        if (depth == seen.len) return error.FormTreeTooDeep;
        depth += 1;
        if (current == .reference) {
            for (seen[0..count]) |previous| if (std.meta.eql(previous, current.reference)) {
                return error.CyclicFormParents;
            };
            seen[count] = current.reference;
            count += 1;
        }
        const dictionary = try snapshot.dereference(current);
        if (dictionary != .dictionary) return error.InvalidFormField;
        if (dictionary.get(key)) |value| return snapshot.dereference(value);
        current = dictionary.get("Parent") orelse return .null;
        if (current == .null) return .null;
    }
}

pub fn fieldFlags(snapshot: *parser.Snapshot, reference: Object) !u32 {
    const raw = try inherit(snapshot, reference, "Ff");
    if (raw == .null) return 0;
    const value = try raw.number();
    if (!std.math.isFinite(value) or value < std.math.minInt(i32) or value > std.math.maxInt(u32)) return error.InvalidFieldFlags;
    if (value < 0) return @bitCast(@as(i32, @intFromFloat(value)));
    return @intFromFloat(value);
}

fn fieldKind(snapshot: *parser.Snapshot, reference: Object, flags: u32) !?Kind {
    const raw = try inherit(snapshot, reference, "FT");
    if (raw == .null) return null;
    if (raw != .name) return error.InvalidFieldType;
    if (std.mem.eql(u8, raw.name, "Tx")) return .Text;
    if (std.mem.eql(u8, raw.name, "Sig")) return .Signature;
    if (std.mem.eql(u8, raw.name, "Ch")) return if (flags & (1 << 17) != 0) .Dropdown else .OptionList;
    if (std.mem.eql(u8, raw.name, "Btn")) return if (flags & (1 << 16) != 0) .Button else if (flags & (1 << 15) != 0) .RadioGroup else .CheckBox;
    return null;
}

pub fn kindOf(snapshot: *parser.Snapshot, reference: parser.Ref) !?Kind {
    const raw = Object{ .reference = reference };
    return fieldKind(snapshot, raw, try fieldFlags(snapshot, raw));
}

pub const FontMatch = struct { text: []const u8, name: []const u8, size: f64, start: usize, end: usize };
pub fn defaultFont(snapshot: *parser.Snapshot, dictionary: Object, decode: Decoder) !?FontMatch {
    const raw = try resolveKey(snapshot, dictionary, "DA");
    if (raw != .string) return null;
    const text = try decode(snapshot.allocator, raw.string);
    var font: []const u8 = "";
    var previous: []const u8 = "";
    var result: ?FontMatch = null;
    var at: usize = 0;
    while (true) {
        while (at < text.len and daSpace(text[at])) at += 1;
        if (at == text.len) break;
        const token_start = at;
        while (at < text.len and !daSpace(text[at])) at += 1;
        const token = text[token_start..at];
        if (std.mem.eql(u8, token, "Tf") and std.mem.startsWith(u8, font, "/")) {
            if (std.fmt.parseFloat(f64, previous)) |size| {
                if (std.math.isFinite(size)) result = .{ .text = text, .name = font, .size = size, .start = @intFromPtr(font.ptr) - @intFromPtr(text.ptr), .end = @intFromPtr(token.ptr) - @intFromPtr(text.ptr) + token.len };
            } else |_| {}
        }
        font = previous;
        previous = token;
    }
    return result;
}

/// The separators of a default appearance string's tokens.
fn daSpace(byte: u8) bool {
    return switch (byte) {
        ' ', '\t', '\r', '\n', 0x0c, 0 => true,
        else => false,
    };
}

fn qualifiedName(snapshot: *parser.Snapshot, raw: Object, allocator: Allocator, decode: Decoder) ![]const u8 {
    var parts: std.ArrayList([]const u8) = .empty;
    var seen: parser.objects.RefMap(void) = .empty;
    var current = raw;
    var missing = false;
    while (true) {
        if (parts.items.len >= 128) return error.FormTreeTooDeep;
        if (current == .reference) {
            if (seen.contains(current.reference)) return error.CyclicFormParents;
            try seen.put(snapshot.allocator, current.reference, {});
        }
        const dictionary = try snapshot.dereference(current);
        if (dictionary != .dictionary) return error.InvalidFormField;
        const name = try resolveKey(snapshot, dictionary, "T");
        if (name != .string and name != .null) return error.InvalidFieldName;
        missing = name == .null;
        try parts.append(snapshot.allocator, if (missing) "undefined" else try decode(snapshot.allocator, name.string));
        current = dictionary.get("Parent") orelse break;
        if (current == .null) break;
    }
    if (parts.items.len == 1 and missing) return allocator.dupe(u8, "");
    std.mem.reverse([]const u8, parts.items);
    return std.mem.join(allocator, ".", parts.items);
}

pub fn widgets(snapshot: *parser.Snapshot, reference: Object) ![]const Object {
    const field = try snapshot.dereference(reference);
    const kids = try resolveKey(snapshot, field, "Kids");
    if (kids == .null) return snapshot.allocator.dupe(Object, &.{reference});
    if (kids != .array) return error.InvalidFieldKids;
    return kids.array;
}

pub fn appearanceReference(snapshot: *parser.Snapshot, field_ref: parser.Ref, widget: Object) !Object {
    const dictionary = try snapshot.dereference(widget);
    const appearances = try resolveKey(snapshot, dictionary, "AP");
    var normal = appearances.get("N") orelse return error.InvalidWidgetAppearance;
    const kind = try kindOf(snapshot, field_ref);
    const resolved = try snapshot.dereference(normal);
    if (resolved == .dictionary and (kind == .CheckBox or kind == .RadioGroup)) {
        const value = try inherit(snapshot, .{ .reference = field_ref }, "V");
        normal = (if (value == .name) resolved.get(value.name) else null) orelse resolved.get("Off") orelse return error.InvalidWidgetAppearance;
    }
    if (normal != .reference or (try snapshot.dereference(normal)) != .stream) return error.InvalidWidgetAppearance;
    return normal;
}

pub fn replaceArray(snapshot: *parser.Snapshot, dictionary: Object, key: []const u8, values: []Object) !Object {
    const previous = dictionary.get(key) orelse Object.null;
    if (previous == .reference) {
        try snapshot.replace(previous.reference, .{ .array = values });
        return dictionary;
    }
    return parser.put(snapshot.allocator, dictionary, key, .{ .array = values });
}

pub fn removeFromTree(snapshot: *parser.Snapshot, field_ref: parser.Ref) !void {
    const allocator = snapshot.allocator;
    var reference = field_ref;
    var seen: std.AutoHashMapUnmanaged(u32, void) = .empty;
    while (true) {
        if (seen.contains(reference.id)) return error.CyclicFormParents;
        if (seen.count() >= 128) return error.FormTreeTooDeep;
        try seen.put(allocator, reference.id, {});
        const field = try snapshot.dereference(.{ .reference = reference });
        const parent = field.get("Parent") orelse Object.null;
        if (parent != .null and parent != .reference) return error.InvalidFormParent;
        const owner = if (parent == .reference) try snapshot.dereference(parent) else try acroForm(snapshot);
        const key = if (parent == .reference) "Kids" else "Fields";
        const children = try resolveKey(snapshot, owner, key);
        if (children != .array) return error.InvalidFieldKids;
        var found: ?usize = null;
        for (children.array, 0..) |child, index| if (child == .reference and std.meta.eql(child.reference, reference)) {
            found = index;
            break;
        };
        const index = found orelse return error.UnknownFormField;
        const updated = try allocator.alloc(Object, children.array.len - 1);
        @memcpy(updated[0..index], children.array[0..index]);
        @memcpy(updated[index..], children.array[index + 1 ..]);
        const changed = try replaceArray(snapshot, owner, key, updated);
        if (parent == .reference) {
            try snapshot.replace(parent.reference, changed);
            if (updated.len == 0) {
                reference = parent.reference;
                continue;
            }
        } else {
            const root = snapshot.trailer.get("Root") orelse return error.InvalidCatalog;
            if (root != .reference) return error.InvalidCatalog;
            const catalog = try snapshot.dereference(root);
            const form = catalog.get("AcroForm") orelse return error.InvalidAcroForm;
            if (form == .reference) try snapshot.replace(form.reference, changed) else try snapshot.replace(root.reference, try parser.put(allocator, catalog, "AcroForm", changed));
        }
        return;
    }
}

fn normalAppearance(snapshot: *parser.Snapshot, widget: Object) !Object {
    const dictionary = try snapshot.dereference(widget);
    const appearance = try resolveKey(snapshot, dictionary, "AP");
    return resolveKey(snapshot, appearance, "N");
}

pub fn onValue(snapshot: *parser.Snapshot, widget: Object) !?[]const u8 {
    const appearance = try normalAppearance(snapshot, widget);
    if (appearance != .dictionary) return null;
    for (appearance.dictionary) |entry| if (!std.mem.eql(u8, entry.key, "Off")) {
        return entry.key;
    };
    return null;
}

pub fn acroForm(snapshot: *parser.Snapshot) !Object {
    const root = snapshot.trailer.get("Root") orelse return .null;
    const catalog = try snapshot.dereference(root);
    return resolveKey(snapshot, catalog, "AcroForm");
}

pub fn list(snapshot: *parser.Snapshot, allocator: Allocator, decode: Decoder) ![]Field {
    const form = try acroForm(snapshot);
    const roots = try resolveKey(snapshot, form, "Fields");
    if (roots == .null) return allocator.alloc(Field, 0);
    if (roots != .array) return error.InvalidFormFields;
    var output: std.ArrayList(Field) = .empty;
    var active: parser.objects.RefMap(void) = .empty;
    for (roots.array) |raw| try visit(snapshot, raw, allocator, decode, &output, &active, 0);
    return output.toOwnedSlice(allocator);
}

fn visit(snapshot: *parser.Snapshot, raw: Object, allocator: Allocator, decode: Decoder, output: *std.ArrayList(Field), active: *parser.objects.RefMap(void), depth: usize) anyerror!void {
    if (depth >= 128) return error.FormTreeTooDeep;
    if (raw != .reference) return;
    if (active.contains(raw.reference)) return error.CyclicFormTree;
    try active.put(snapshot.allocator, raw.reference, {});
    defer _ = active.remove(raw.reference);
    const field = try snapshot.dereference(raw);
    if (field != .dictionary) return;
    const kids = try resolveKey(snapshot, field, "Kids");
    var nonterminal = false;
    if (kids == .array) {
        for (kids.array) |kid| {
            // pdf-lib normalizes a merged field/widget to /Kids [itself].
            if (kid == .reference and std.meta.eql(kid.reference, raw.reference)) continue;
            const dictionary = try snapshot.dereference(kid);
            if (dictionary == .dictionary and dictionary.get("T") != null) nonterminal = true;
        }
    } else if (kids != .null) return error.InvalidFieldKids;
    if (nonterminal) {
        for (kids.array) |kid| try visit(snapshot, kid, allocator, decode, output, active, depth + 1);
        return;
    }
    if (try terminalInfo(snapshot, raw, field, allocator, decode)) |info| try output.append(allocator, info);
}

/// Whether one of a field's widgets lacks a usable normal appearance (the
/// listing's `needs_appearance`).
fn widgetsNeedAppearance(snapshot: *parser.Snapshot, kind: Kind, widget_list: []const Object) !bool {
    if (kind == .Signature) return false;
    for (widget_list) |widget| {
        if (kind == .CheckBox or kind == .RadioGroup) {
            const appearance = try normalAppearance(snapshot, widget);
            const state = try resolveKey(snapshot, try snapshot.dereference(widget), "AS");
            if (appearance != .dictionary or (state == .name and appearance.get(state.name) == null)) return true;
        } else {
            const appearances = try resolveKey(snapshot, try snapshot.dereference(widget), "AP");
            if (!try snapshot.isStream(appearances.get("N") orelse .null)) return true;
        }
    }
    return false;
}

/// Whether a listed field would have `needs_appearance` set, walking the
/// same fields as `list` without building their entries; stops at the first.
pub fn anyNeedsAppearance(snapshot: *parser.Snapshot) !bool {
    const form = try acroForm(snapshot);
    const roots = try resolveKey(snapshot, form, "Fields");
    if (roots == .null) return false;
    if (roots != .array) return error.InvalidFormFields;
    var active: parser.objects.RefMap(void) = .empty;
    for (roots.array) |raw| if (try visitNeedsAppearance(snapshot, raw, &active, 0)) return true;
    return false;
}

fn visitNeedsAppearance(snapshot: *parser.Snapshot, raw: Object, active: *parser.objects.RefMap(void), depth: usize) anyerror!bool {
    if (depth >= 128) return error.FormTreeTooDeep;
    if (raw != .reference) return false;
    if (active.contains(raw.reference)) return error.CyclicFormTree;
    try active.put(snapshot.allocator, raw.reference, {});
    defer _ = active.remove(raw.reference);
    const field = try snapshot.dereference(raw);
    if (field != .dictionary) return false;
    const kids = try resolveKey(snapshot, field, "Kids");
    var nonterminal = false;
    if (kids == .array) {
        for (kids.array) |kid| {
            if (kid == .reference and std.meta.eql(kid.reference, raw.reference)) continue;
            const dictionary = try snapshot.dereference(kid);
            if (dictionary == .dictionary and dictionary.get("T") != null) nonterminal = true;
        }
    } else if (kids != .null) return error.InvalidFieldKids;
    if (nonterminal) {
        for (kids.array) |kid| if (try visitNeedsAppearance(snapshot, kid, active, depth + 1)) return true;
        return false;
    }
    const flags = try fieldFlags(snapshot, raw);
    const kind = (try fieldKind(snapshot, raw, flags)) orelse return false;
    return widgetsNeedAppearance(snapshot, kind, try widgets(snapshot, raw));
}

/// The listing entry of the terminal field `raw` (dictionary `field`), or
/// null when it is not a field kind the listing reports.
fn terminalInfo(snapshot: *parser.Snapshot, raw: Object, field: Object, allocator: Allocator, decode: Decoder) !?Field {
    const flags = try fieldFlags(snapshot, raw);
    const kind = (try fieldKind(snapshot, raw, flags)) orelse return null;
    var info = Field{ .reference = raw.reference, .name = try qualifiedName(snapshot, raw, allocator, decode), .kind = kind, .flags = flags };
    const value = try inherit(snapshot, raw, "V");
    if (kind == .Text) {
        if (value == .string) info.text = try decode(allocator, value.string);
        const maximum = try resolveKey(snapshot, field, "MaxLen");
        if (maximum == .integer or maximum == .real) info.max_length = try maximum.number();
        const alignment = try resolveKey(snapshot, field, "Q");
        if (alignment == .integer or alignment == .real) info.alignment = try alignment.number();
    }
    const widget_list = try widgets(snapshot, raw);
    if (widget_list.len > std.math.maxInt(u32)) return error.TooManyWidgets;
    info.widget_count = @intCast(widget_list.len);
    if (kind == .CheckBox and widget_list.len > 0) {
        if (try onValue(snapshot, widget_list[0])) |on| info.checked = value == .name and std.mem.eql(u8, on, value.name);
    }
    info.needs_appearance = try widgetsNeedAppearance(snapshot, kind, widget_list);
    if (kind == .RadioGroup) {
        const exports = try radioExports(snapshot, field);
        const on_values = try radioOnValues(snapshot, raw);
        const options = try allocator.alloc([]const u8, if (exports) |values| values.len else on_values.len);
        for (options, 0..) |*option, index| option.* = if (exports) |values| try decode(allocator, values[index].string) else try nameText(allocator, on_values[index]);
        info.options = options;
        if (value == .name and !std.mem.eql(u8, value.name, "Off")) {
            var selected: ?[]const u8 = null;
            if (exports) |values| for (on_values, 0..) |on, index| if (std.mem.eql(u8, on, value.name)) {
                if (index >= values.len) return error.InvalidRadioValue;
                selected = try decode(allocator, values[index].string);
                break;
            };
            info.selected = try allocator.dupe([]const u8, &.{selected orelse try nameText(allocator, value.name)});
        }
    } else if (kind == .Dropdown or kind == .OptionList) {
        var options: std.ArrayList([]const u8) = .empty;
        for (try choiceOptions(snapshot, field)) |choice| try options.append(allocator, try decode(allocator, choice.display.string));
        info.options = try options.toOwnedSlice(allocator);
        var selected: std.ArrayList([]const u8) = .empty;
        if (value == .string) try selected.append(allocator, try decode(allocator, value.string)) else if (value == .array) for (value.array) |item| {
            const text = try snapshot.dereference(item);
            if (text == .string) try selected.append(allocator, try decode(allocator, text.string));
        };
        info.selected = try selected.toOwnedSlice(allocator);
    }
    return info;
}

/// The listing entry of one terminal field, as `list` reports it; null when
/// the field is not a terminal field of a listed kind.
/// `single`, for a field `list` would include: it is reached from the
/// form's /Fields through /Kids (checked by following /Parent up), without
/// listing every field.
pub fn listed(snapshot: *parser.Snapshot, reference: parser.Ref, allocator: Allocator, decode: Decoder) !?Field {
    // (A removed field is no object.)
    const object = snapshot.dereference(.{ .reference = reference }) catch |failure| return if (failure == error.MissingPdfObject) null else failure;
    if (object != .dictionary) return null;
    const info = try single(snapshot, reference, allocator, decode) orelse return null;
    var current = reference;
    var depth: usize = 0;
    while (depth < 128) : (depth += 1) {
        const dictionary = try snapshot.dereference(.{ .reference = current });
        if (dictionary != .dictionary) return null;
        const parent = dictionary.get("Parent") orelse {
            const roots = try resolveKey(snapshot, try acroForm(snapshot), "Fields");
            if (roots != .array) return null;
            for (roots.array) |root| if (root == .reference and std.meta.eql(root.reference, current)) return info;
            return null;
        };
        if (parent != .reference) return null;
        const kids = try resolveKey(snapshot, try snapshot.dereference(parent), "Kids");
        if (kids != .array) return null;
        var found = false;
        for (kids.array) |kid| if (kid == .reference and std.meta.eql(kid.reference, current)) {
            found = true;
            break;
        };
        if (!found) return null;
        current = parent.reference;
    }
    return null;
}

pub fn single(snapshot: *parser.Snapshot, reference: parser.Ref, allocator: Allocator, decode: Decoder) !?Field {
    const raw: Object = .{ .reference = reference };
    const field = try snapshot.dereference(raw);
    if (field != .dictionary) return null;
    const kids = try resolveKey(snapshot, field, "Kids");
    if (kids == .array) {
        for (kids.array) |kid| {
            if (kid == .reference and std.meta.eql(kid.reference, reference)) continue;
            const dictionary = try snapshot.dereference(kid);
            if (dictionary == .dictionary and dictionary.get("T") != null) return null;
        }
    } else if (kids != .null) return error.InvalidFieldKids;
    return terminalInfo(snapshot, raw, field, allocator, decode);
}

pub fn unicode(allocator: Allocator, text: []const u8) !Object {
    var output: std.Io.Writer.Allocating = .init(allocator);
    try output.writer.writeAll("\xfe\xff");
    var iterator = (try std.unicode.Utf8View.init(text)).iterator();
    while (iterator.nextCodepoint()) |point| {
        if (point <= 0xffff) try output.writer.writeInt(u16, @intCast(point), .big) else {
            const scalar = point - 0x10000;
            try output.writer.writeInt(u16, @intCast(0xd800 + (scalar >> 10)), .big);
            try output.writer.writeInt(u16, @intCast(0xdc00 + (scalar & 1023)), .big);
        }
    }
    return .{ .string = output.written() };
}

fn utf16Length(text: []const u8) !usize {
    var length: usize = 0;
    var iterator = (try std.unicode.Utf8View.init(text)).iterator();
    while (iterator.nextCodepoint()) |point| length += if (point > 0xffff) @as(usize, 2) else 1;
    return length;
}

pub fn create(snapshot: *parser.Snapshot, kind: Kind, name: []const u8, decode: Decoder) !parser.Ref {
    var parts: std.ArrayList([]const u8) = .empty;
    var split = std.mem.splitScalar(u8, name, '.');
    while (split.next()) |part| {
        if (part.len == 0) return error.InvalidFieldName;
        if (parts.items.len >= 127) return error.FormTreeTooDeep;
        try parts.append(snapshot.allocator, part);
    }
    try apply(snapshot, .{ .action = .ensure }, decode);
    const root = try snapshot.dereference(snapshot.trailer.get("Root").?);
    var parent = root.get("AcroForm").?;
    var root_parent = true;
    for (parts.items, 0..) |part, index| {
        const last = index == parts.items.len - 1;
        var dictionary = try snapshot.dereference(parent);
        const key = if (root_parent) "Fields" else "Kids";
        const children = try resolveKey(snapshot, dictionary, key);
        if (children != .array) return error.InvalidFormFields;
        var existing: ?Object = null;
        for (children.array) |child| {
            if (child != .reference) continue;
            const child_dictionary = try snapshot.dereference(child);
            const partial = try resolveKey(snapshot, child_dictionary, "T");
            if (partial == .string and std.mem.eql(u8, try decode(snapshot.allocator, partial.string), part)) {
                existing = child;
                break;
            }
        }
        if (existing) |child| {
            if (last) return error.FieldAlreadyExists;
            const child_dictionary = try snapshot.dereference(child);
            const kids = try resolveKey(snapshot, child_dictionary, "Kids");
            var branch = false;
            if (kids == .array) for (kids.array) |kid| {
                if (kid == .reference and std.meta.eql(kid.reference, child.reference)) continue;
                if ((try snapshot.dereference(kid)).get("T") != null) branch = true;
            };
            if (!branch) return error.FieldAlreadyExists;
            parent = child;
        } else {
            var field = Object{ .dictionary = &.{} };
            field = try parser.put(snapshot.allocator, field, "T", try unicode(snapshot.allocator, part));
            field = try parser.put(snapshot.allocator, field, "Kids", .{ .array = &.{} });
            if (!root_parent) field = try parser.put(snapshot.allocator, field, "Parent", parent);
            if (last) {
                const field_type = switch (kind) {
                    .Text => "Tx",
                    .Dropdown, .OptionList => "Ch",
                    .Signature => "Sig",
                    else => "Btn",
                };
                field = try parser.put(snapshot.allocator, field, "FT", .{ .name = field_type });
                const flags: u32 = switch (kind) {
                    .RadioGroup => 1 << 15,
                    .Button => 1 << 16,
                    .Dropdown => 1 << 17,
                    else => 0,
                };
                if (flags != 0) field = try parser.put(snapshot.allocator, field, "Ff", .{ .integer = flags });
            }
            const added = try snapshot.add(field);
            const values = try snapshot.allocator.alloc(Object, children.array.len + 1);
            @memcpy(values[0..children.array.len], children.array);
            values[children.array.len] = added;
            dictionary = try parser.put(snapshot.allocator, dictionary, key, .{ .array = values });
            try snapshot.replace(parent.reference, dictionary);
            if (last) return added.reference;
            parent = added;
        }
        root_parent = false;
    }
    return error.InvalidFieldName;
}

pub fn apply(snapshot: *parser.Snapshot, edit: Edit, decode: Decoder) !void {
    const allocator = snapshot.allocator;
    var root = snapshot.trailer.get("Root");
    if (root == null) {
        root = try snapshot.add(.{ .dictionary = try allocator.dupe(parser.objects.Entry, &.{.{ .key = "Type", .value = .{ .name = "Catalog" } }}) });
        snapshot.trailer = try parser.put(allocator, snapshot.trailer, "Root", root.?);
    }
    if (root.? != .reference) return error.InvalidCatalog;
    var catalog = try snapshot.dereference(root.?);
    var form = try resolveKey(snapshot, catalog, "AcroForm");
    if (form == .null) form = .{ .dictionary = &.{} };
    if (form != .dictionary) return error.InvalidAcroForm;
    if (edit.action == .ensure or edit.action == .delete_xfa) {
        if (edit.action == .ensure) {
            const fields = try resolveKey(snapshot, form, "Fields");
            if (fields != .array) form = try parser.put(allocator, form, "Fields", .{ .array = &.{} });
        } else form = try parser.omit(allocator, form, &.{"XFA"});
        if (catalog.get("AcroForm")) |raw| {
            if (raw == .reference) {
                try snapshot.replace(raw.reference, form);
                return;
            }
        }
        const existing = catalog.get("AcroForm") orelse Object.null;
        catalog = try parser.put(allocator, catalog, "AcroForm", if (existing == .dictionary) form else try snapshot.add(form));
        try snapshot.replace(root.?.reference, catalog);
        return;
    }
    const reference = Object{ .reference = edit.reference };
    var field = try snapshot.dereference(reference);
    var flags = try fieldFlags(snapshot, reference);
    const kind = (try fieldKind(snapshot, reference, flags)) orelse return error.UnknownFormField;
    switch (edit.action) {
        .flags => field = try parser.put(allocator, field, "Ff", .{ .integer = (flags & ~edit.clear) | edit.set }),
        .text => {
            if (kind != .Text) return error.UnexpectedFieldType;
            const maximum = try resolveKey(snapshot, field, "MaxLen");
            if (edit.text) |text| {
                if (maximum != .null and @as(f64, @floatFromInt(try utf16Length(text))) > try maximum.number()) return error.ExceededMaxLength;
                field = if (text.len == 0) try parser.omit(allocator, field, &.{"V"}) else try parser.put(allocator, field, "V", try unicode(allocator, text));
            } else field = try parser.omit(allocator, field, &.{"V"});
            flags &= ~@as(u32, 1 << 25);
            field = try parser.put(allocator, field, "Ff", .{ .integer = flags });
        },
        .max_length, .alignment => {
            if (kind != .Text) return error.UnexpectedFieldType;
            const key = if (edit.action == .max_length) "MaxLen" else "Q";
            if (edit.number) |number| {
                if (!std.math.isFinite(number) or number < 0 or number > 9007199254740991) return error.InvalidFieldNumber;
                if (edit.action == .alignment and number != 0 and number != 1 and number != 2) return error.InvalidFieldAlignment;
                if (edit.action == .max_length) {
                    const value = try inherit(snapshot, reference, "V");
                    if (value == .string and @as(f64, @floatFromInt(try utf16Length(try decode(allocator, value.string)))) > number) return error.InvalidMaxLength;
                }
                field = try parser.put(allocator, field, key, .{ .real = number });
            } else field = try parser.omit(allocator, field, &.{key});
        },
        .font_size => {
            if (!isTextual(kind)) return error.UnexpectedFieldType;
            const number = edit.number orelse return error.InvalidFontSize;
            if (!std.math.isFinite(number) or number < 0) return error.InvalidFontSize;
            if (field.get("DA") == null) return error.MissingDAEntry;
            const match = (try defaultFont(snapshot, field, decode)) orelse return error.MissingTfOperator;
            var output: std.Io.Writer.Allocating = .init(allocator);
            try output.writer.print("{s} {s} {d} Tf {s}", .{ match.text[0..match.start], match.name, number, match.text[match.end..] });
            field = try parser.put(allocator, field, "DA", .{ .string = output.written() });
        },
        .choice_options, .choice_add, .choice_select, .choice_clear => field = try editChoice(snapshot, field, reference, kind, edit, decode),
        .checked, .radio_select, .radio_clear => {
            if (kind != (if (edit.action == .checked) Kind.CheckBox else Kind.RadioGroup)) return error.UnexpectedFieldType;
            const children = try widgets(snapshot, reference);
            const on = if (children.len == 0) null else try onValue(snapshot, children[0]);
            const value = if (edit.action == .radio_select) try selectedRadioValue(snapshot, field, reference, edit.text orelse return error.InvalidRadioValue, decode) else if (edit.action == .checked and edit.checked) on orelse "Yes" else "Off";
            field = try parser.put(allocator, field, "V", .{ .name = value });
            const updated = try allocator.dupe(Object, children);
            for (children, updated) |raw, *target| {
                const own_on = try onValue(snapshot, raw);
                const state = if (own_on != null and std.mem.eql(u8, own_on.?, value)) value else "Off";
                if (raw == .reference and std.meta.eql(raw.reference, edit.reference)) field = try parser.put(allocator, field, "AS", .{ .name = state }) else {
                    const widget = try parser.put(allocator, try snapshot.dereference(raw), "AS", .{ .name = state });
                    if (raw == .reference) try snapshot.replace(raw.reference, widget) else target.* = widget;
                }
            }
            if (field.get("Kids") != null) field = try parser.put(allocator, field, "Kids", .{ .array = updated });
        },
        else => unreachable,
    }
    try snapshot.replace(edit.reference, field);
}

/// Writes `fields` as JSON with the property names and values `formFields`
/// gives JS through Node-API; false when a string is not valid UTF-8 or a
/// number is not finite, which the JSON could not carry the same way.
pub fn writeFieldsJson(writer: *std.Io.Writer, fields: []const Field) !bool {
    try writer.writeByte('[');
    for (fields, 0..) |field, index| {
        if (index > 0) try writer.writeByte(',');
        try writer.print("{{\"reference\":{{\"id\":{d},\"generation\":{d}}},\"name\":", .{ field.reference.id, field.reference.generation });
        if (!try jsonString(writer, field.name)) return false;
        try writer.print(",\"kind\":\"{s}\",\"flags\":{d},\"text\":", .{ @tagName(field.kind), field.flags });
        if (field.text) |text| {
            if (!try jsonString(writer, text)) return false;
        } else try writer.writeAll("null");
        try writer.writeAll(",\"maxLength\":");
        if (field.max_length) |length| {
            if (!try jsonNumber(writer, length)) return false;
        } else try writer.writeAll("null");
        try writer.writeAll(",\"alignment\":");
        if (!try jsonNumber(writer, field.alignment)) return false;
        try writer.print(",\"checked\":{},\"options\":", .{field.checked});
        if (!try jsonStrings(writer, field.options)) return false;
        try writer.writeAll(",\"selected\":");
        if (!try jsonStrings(writer, field.selected)) return false;
        try writer.print(",\"widgetCount\":{d},\"needsAppearance\":{}}}", .{ field.widget_count, field.needs_appearance });
    }
    try writer.writeByte(']');
    return true;
}

fn jsonNumber(writer: *std.Io.Writer, value: f64) !bool {
    if (!std.math.isFinite(value)) return false;
    // Zig prints the shortest decimal that reads back as the same double.
    if (value == 0) try writer.writeAll(if (std.math.signbit(value)) "-0" else "0") else try writer.print("{d}", .{value});
    return true;
}

fn jsonStrings(writer: *std.Io.Writer, values: []const []const u8) !bool {
    try writer.writeByte('[');
    for (values, 0..) |value, index| {
        if (index > 0) try writer.writeByte(',');
        if (!try jsonString(writer, value)) return false;
    }
    try writer.writeByte(']');
    return true;
}

fn jsonString(writer: *std.Io.Writer, value: []const u8) !bool {
    if (!std.unicode.utf8ValidateSlice(value)) return false;
    try writer.writeByte('"');
    var start: usize = 0;
    for (value, 0..) |byte, index| {
        if (byte >= 0x20 and byte != '"' and byte != '\\') continue;
        try writer.writeAll(value[start..index]);
        try writer.print("\\u{x:0>4}", .{byte});
        start = index + 1;
    }
    try writer.writeAll(value[start..]);
    try writer.writeByte('"');
    return true;
}

test "form field JSON matches the field listing" {
    var buffer: [512]u8 = undefined;
    var writer: std.Io.Writer = .fixed(&buffer);
    const fields = [_]Field{.{ .reference = .{ .id = 7, .generation = 1 }, .name = "a\"b\\c\n\u{e9}", .kind = .Text, .flags = 4096, .text = "x", .max_length = 0.1, .alignment = 2, .options = &.{ "p", "q" }, .widget_count = 3, .needs_appearance = true }};
    try std.testing.expect(try writeFieldsJson(&writer, &fields));
    try std.testing.expectEqualStrings(
        \\[{"reference":{"id":7,"generation":1},"name":"a\u0022b\u005cc\u000aé","kind":"Text","flags":4096,"text":"x","maxLength":0.1,"alignment":2,"checked":false,"options":["p","q"],"selected":[],"widgetCount":3,"needsAppearance":true}]
    , writer.buffered());
    writer = .fixed(&buffer);
    try std.testing.expect(!try writeFieldsJson(&writer, &.{.{ .reference = .{ .id = 1 }, .name = "\xff", .kind = .Text, .flags = 0 }}));
}
