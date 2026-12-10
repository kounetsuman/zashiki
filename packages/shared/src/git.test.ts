import { describe, expect, it } from "vitest";

import { isSafeRepoRelativePath, parseGitDiffResponse } from "./git.js";

describe("isSafeRepoRelativePath (pure function guarding against path traversal)", () => {
  const ok = [
    "a.ts",
    "dir/sub/a.ts",
    "newdir/",
    "日本語/ファイル.md",
    "-starts-with-dash.txt",
    "has space.txt",
    'we "quoted".txt',
    "line\nbreak.txt",
  ];
  const ng = [
    "",
    "/abs/path.ts",
    "../escape.ts",
    "dir/../../escape.ts",
    "dir/..",
    "..",
    ".",
    "./a.ts",
    "dir//double.ts",
    "nul\0byte.ts",
    "C:\\windows\\path",
  ];
  for (const p of ok) {
    it(`allow: ${JSON.stringify(p)}`, () => {
      expect(isSafeRepoRelativePath(p)).toBe(true);
    });
  }
  for (const p of ng) {
    it(`reject: ${JSON.stringify(p)}`, () => {
      expect(isSafeRepoRelativePath(p)).toBe(false);
    });
  }
});

describe("parseGitDiffResponse", () => {
  const ok = {
    oldText: "a\n",
    newText: "b\n",
    binary: false,
    tooLarge: false,
    added: 1,
    removed: 1,
  };

  it("accepts a well-formed payload", () => {
    expect(parseGitDiffResponse(ok)).toEqual(ok);
  });

  it("accepts empty bodies for a binary or too-large diff", () => {
    const big = { ...ok, oldText: "", newText: "", tooLarge: true };
    expect(parseGitDiffResponse(big)).toEqual(big);
  });

  it("rejects a missing flag or a negative count", () => {
    expect(() => parseGitDiffResponse({ ...ok, binary: undefined })).toThrow();
    expect(() => parseGitDiffResponse({ ...ok, added: -1 })).toThrow();
  });
});
