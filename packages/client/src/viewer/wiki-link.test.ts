import { describe, expect, it } from "vitest";

import { parseWikiLink, resolveWikiLink } from "./wiki-link.js";

describe("parseWikiLink", () => {
  it("reads a bare target", () => {
    expect(parseWikiLink("A note")).toEqual({
      target: "A note",
      heading: null,
      label: null,
    });
  });

  it("reads a heading and a display label", () => {
    expect(parseWikiLink("A note#Section|shown")).toEqual({
      target: "A note",
      heading: "Section",
      label: "shown",
    });
  });

  it("trims spaces around each part", () => {
    expect(parseWikiLink(" A note # Section | shown ")).toEqual({
      target: "A note",
      heading: "Section",
      label: "shown",
    });
  });

  it("returns null for an empty target", () => {
    expect(parseWikiLink("")).toBeNull();
    expect(parseWikiLink("  |label")).toBeNull();
  });
});

describe("resolveWikiLink", () => {
  const files = [
    "notes/a.md",
    "notes/sub/b.md",
    "other/b.md",
    "deep/x/y/b.md",
    "img/photo.png",
    "c.md",
  ];

  it("matches a name against a Markdown file of that name", () => {
    expect(resolveWikiLink("a", "notes/sub/b.md", files)).toBe("notes/a.md");
  });

  it("matches a name that already ends in .md", () => {
    expect(resolveWikiLink("a.md", "c.md", files)).toBe("notes/a.md");
  });

  it("matches a non-Markdown file by its full file name", () => {
    expect(resolveWikiLink("photo.png", "c.md", files)).toBe("img/photo.png");
  });

  it("prefers the file in the linking file's own folder", () => {
    expect(resolveWikiLink("b", "other/c.md", files)).toBe("other/b.md");
    expect(resolveWikiLink("b", "notes/sub/z.md", files)).toBe(
      "notes/sub/b.md",
    );
  });

  it("otherwise prefers the shallowest path, then the alphabetically first", () => {
    expect(resolveWikiLink("b", "c.md", files)).toBe("other/b.md");
  });

  it("matches a target with folders against the end of the path", () => {
    expect(resolveWikiLink("sub/b", "c.md", files)).toBe("notes/sub/b.md");
    expect(resolveWikiLink("y/b", "c.md", files)).toBe("deep/x/y/b.md");
  });

  it("does not match a partial folder or file name", () => {
    expect(resolveWikiLink("ub/b", "c.md", files)).toBeNull();
    expect(resolveWikiLink("hoto.png", "c.md", files)).toBeNull();
  });

  it("returns null when nothing matches", () => {
    expect(resolveWikiLink("missing", "c.md", files)).toBeNull();
  });

  it("falls back to ignoring case when no file matches the case as written", () => {
    expect(resolveWikiLink("A", "c.md", files)).toBe("notes/a.md");
    expect(resolveWikiLink("b", "c.md", [...files, "B.md"])).toBe("other/b.md");
  });

  it("matches a name whose accented letters are stored decomposed, returning the path as listed", () => {
    const stored = `notes/${"ガイド".normalize("NFD")}.md`;
    expect(resolveWikiLink("ガイド".normalize("NFC"), "c.md", [stored])).toBe(
      stored,
    );
  });
});
