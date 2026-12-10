import { describe, expect, it } from "vitest";

import {
  fsListResponseSchema,
  fsRenameRequestSchema,
  isSinglePathSegment,
} from "./fs-tree.js";

describe("fs-tree zod schema", () => {
  it("response: entries and truncated", () => {
    const ok = fsListResponseSchema.safeParse({
      entries: [{ name: "a", kind: "dir" }],
      truncated: false,
    });
    expect(ok.success).toBe(true);
    const bad = fsListResponseSchema.safeParse({
      entries: [{ name: "a", kind: "socket" }],
      truncated: false,
    });
    expect(bad.success).toBe(false);
  });
});

describe("isSinglePathSegment", () => {
  it("accepts a plain name", () => {
    expect(isSinglePathSegment("readme.md")).toBe(true);
    expect(isSinglePathSegment("a file with spaces.txt")).toBe(true);
    expect(isSinglePathSegment(".gitignore")).toBe(true);
  });

  it("rejects empty, dot, and dot-dot", () => {
    expect(isSinglePathSegment("")).toBe(false);
    expect(isSinglePathSegment(".")).toBe(false);
    expect(isSinglePathSegment("..")).toBe(false);
  });

  it("rejects path separators and control characters", () => {
    expect(isSinglePathSegment("a/b")).toBe(false);
    expect(isSinglePathSegment("a\\b")).toBe(false);
    expect(isSinglePathSegment("../escape")).toBe(false);
    expect(isSinglePathSegment("with\nnewline")).toBe(false);
  });
});

describe("fsRenameRequestSchema", () => {
  it("rejects a newName that is not a single segment", () => {
    expect(
      fsRenameRequestSchema.safeParse({
        repoPath: "/repo",
        path: "a/b.txt",
        newName: "../c.txt",
      }).success,
    ).toBe(false);
  });
  it("accepts a valid rename request", () => {
    expect(
      fsRenameRequestSchema.safeParse({
        repoPath: "/repo",
        path: "a/b.txt",
        newName: "c.txt",
      }).success,
    ).toBe(true);
  });
});
