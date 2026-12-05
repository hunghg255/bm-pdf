const std = @import("std");
const napi = @import("napi");

pub fn build(builder: *std.Build) void {
    const target = builder.standardTargetOptions(.{});
    const optimize = builder.standardOptimizeOption(.{});
    const addon = napi.addAddon(builder, .{
        .name = "bm-pdf",
        .root_source_file = builder.path("src/lib.zig"),
        .target = target,
        .optimize = optimize,
        .napi = builder.dependency("napi", .{}),
    });
    addon.install(builder);
    const tests = builder.addTest(.{ .root_module = builder.createModule(.{
        .root_source_file = builder.path("src/pdf.zig"),
        .target = target,
        .optimize = optimize,
    }) });
    builder.step("test", "Run PDF core tests").dependOn(&builder.addRunArtifact(tests).step);
}
