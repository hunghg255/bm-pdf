const std = @import("std");
const napi = @import("napi");

pub fn build(builder: *std.Build) void {
    const target = builder.standardTargetOptions(.{});
    const optimize = builder.standardOptimizeOption(.{});
    const strip = builder.option(bool, "strip", "Strip debug info (default: napi-zig's choice per optimize mode)");
    const addon = napi.addAddon(builder, .{
        .name = "bm-pdf",
        .root_source_file = builder.path("src/lib.zig"),
        .target = target,
        .optimize = optimize,
        .napi = builder.dependency("napi", .{}),
        .strip = strip,
    });
    addon.install(builder);
    const tests = builder.addTest(.{ .root_module = builder.createModule(.{
        .root_source_file = builder.path("src/pdf.zig"),
        .target = target,
        .optimize = optimize,
        // The addon links libc; so do the tests, to cover its allocator.
        .link_libc = true,
    }) });
    builder.step("test", "Run PDF core tests").dependOn(&builder.addRunArtifact(tests).step);
    const core = builder.createModule(.{ .root_source_file = builder.path("src/pdf.zig"), .target = target, .optimize = optimize, .strip = strip });
    const bench = builder.addExecutable(.{ .name = "bench-load-save", .root_module = builder.createModule(.{
        .root_source_file = builder.path("bench/zig/load_save.zig"),
        .target = target,
        .optimize = optimize,
        .imports = &.{.{ .name = "pdf", .module = core }},
        .link_libc = true,
        .strip = strip,
    }) });
    builder.step("bench", "Build the native load/save benchmark (zig-out/bin)").dependOn(&builder.addInstallArtifact(bench, .{}).step);
}
