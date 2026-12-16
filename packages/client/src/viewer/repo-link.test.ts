import { describe, expect, it } from "vitest";

import { isLocalLink, resolveRepoLink } from "./repo-link.js";

describe("isLocalLink", () => {
  it("is true for anything that would resolve against the app's own address", () => {
    for (const href of [
      "a.md",
      "./a.md",
      "../a.md",
      "/a.md",
      "?q=1",
      "a.ts:42",
      "",
      "http:a.md",
    ]) {
      expect(isLocalLink(href), href).toBe(true);
    }
  });

  it("is false for web links, headings of the same file and other schemes", () => {
    for (const href of [
      "https://example.com/a.md",
      "//example.com/a.md",
      "#heading",
      "mailto:a@example.com",
      "tel:123",
    ]) {
      expect(isLocalLink(href), href).toBe(false);
    }
  });
});

describe("resolveRepoLink", () => {
  it("resolves against the linking file's folder", () => {
    expect(resolveRepoLink("a.md", "docs/index.md")).toBe("docs/a.md");
    expect(resolveRepoLink("./sub/a.md", "docs/index.md")).toBe(
      "docs/sub/a.md",
    );
    expect(resolveRepoLink("../a.md", "docs/index.md")).toBe("a.md");
    expect(resolveRepoLink("a.md", "README.md")).toBe("a.md");
  });

  it("resolves a leading slash against the repo root", () => {
    expect(resolveRepoLink("/src/a.ts", "docs/index.md")).toBe("src/a.ts");
  });

  it("drops the query and heading, and decodes the path", () => {
    expect(resolveRepoLink("a.md?x=1#part", "index.md")).toBe("a.md");
    expect(resolveRepoLink("%E3%83%A1%E3%83%A2%20%231.md", "index.md")).toBe(
      "メモ #1.md",
    );
  });

  it("drops a line number after the file name", () => {
    expect(resolveRepoLink("a.ts:42", "index.md")).toBe("a.ts");
    expect(resolveRepoLink("src/a.ts:42:7", "index.md")).toBe("src/a.ts");
  });

  it("returns null for a path outside the repo, also when encoded", () => {
    for (const href of ["../a.md", "/../a.md", "%2e%2e/a.md", "..%2Fa.md"]) {
      expect(resolveRepoLink(href, "index.md"), href).toBeNull();
    }
  });

  it("returns null for a link that names no file", () => {
    for (const href of [
      "",
      "?x=1",
      "/",
      ".",
      "docs/",
      "docs/..",
      "%ZZ.md",
      "http:a.md",
    ]) {
      expect(resolveRepoLink(href, "index.md"), href).toBeNull();
    }
  });
});
