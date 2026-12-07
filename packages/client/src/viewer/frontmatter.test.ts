import { describe, expect, it } from "vitest";

import { splitFrontmatter } from "./frontmatter.js";

describe("splitFrontmatter", () => {
  it("reads key: value lines and returns the body after the closing fence", () => {
    const { frontmatter, body } = splitFrontmatter(
      "---\ntitle: A note\ncreated: 2026-12-07\n---\n# Heading\n",
    );
    expect(frontmatter).toEqual({
      kind: "properties",
      properties: [
        { key: "title", value: "A note" },
        { key: "created", value: "2026-12-07" },
      ],
    });
    expect(body).toBe("# Heading\n");
  });

  it("returns no frontmatter and the whole source when the file does not open with a fence", () => {
    const source = "# Heading\n\n---\ntitle: x\n---\n";
    expect(splitFrontmatter(source)).toEqual({
      frontmatter: null,
      body: source,
    });
  });

  it("returns no frontmatter when the opening fence is never closed", () => {
    const source = "---\ntitle: x\n# Heading\n";
    expect(splitFrontmatter(source)).toEqual({
      frontmatter: null,
      body: source,
    });
  });

  it("accepts CRLF line endings, a byte order mark, and `...` as the closing fence", () => {
    const { frontmatter, body } = splitFrontmatter(
      "\uFEFF---\r\ntitle: x\r\n...\r\nbody\r\n",
    );
    expect(frontmatter).toEqual({
      kind: "properties",
      properties: [{ key: "title", value: "x" }],
    });
    expect(body).toBe("body\r\n");
  });

  it("reads a block list and a flow list as list values", () => {
    const { frontmatter } = splitFrontmatter(
      "---\ntags:\n  - a\n  - 'b c'\naliases: [x, \"y\"]\n---\n",
    );
    expect(frontmatter).toEqual({
      kind: "properties",
      properties: [
        { key: "tags", value: ["a", "b c"] },
        { key: "aliases", value: ["x", "y"] },
      ],
    });
  });

  it("strips matching quotes and keeps an empty value empty", () => {
    const { frontmatter } = splitFrontmatter(
      "---\ntitle: \"Quoted: yes\"\nsummary: 'single'\nempty:\n---\n",
    );
    expect(frontmatter).toEqual({
      kind: "properties",
      properties: [
        { key: "title", value: "Quoted: yes" },
        { key: "summary", value: "single" },
        { key: "empty", value: "" },
      ],
    });
  });

  it("skips comments and blank lines", () => {
    const { frontmatter } = splitFrontmatter(
      "---\n# a comment\n\ntitle: x\n---\n",
    );
    expect(frontmatter).toEqual({
      kind: "properties",
      properties: [{ key: "title", value: "x" }],
    });
  });

  it("keeps a block it cannot read as properties as raw text (nested maps, multi-line strings)", () => {
    const { frontmatter, body } = splitFrontmatter(
      "---\nauthor:\n  name: someone\n---\nbody\n",
    );
    expect(frontmatter).toEqual({
      kind: "raw",
      text: "author:\n  name: someone",
    });
    expect(body).toBe("body\n");
  });

  it("returns no frontmatter for an empty block", () => {
    expect(splitFrontmatter("---\n---\nbody\n")).toEqual({
      frontmatter: null,
      body: "body\n",
    });
  });

  it("reads a block list written without indentation", () => {
    const { frontmatter } = splitFrontmatter("---\ntags:\n- a\n- b\n---\n");
    expect(frontmatter).toEqual({
      kind: "properties",
      properties: [{ key: "tags", value: ["a", "b"] }],
    });
  });

  it("keeps a comma inside a quoted flow list item", () => {
    const { frontmatter } = splitFrontmatter(
      "---\ntags: [a, \"b, c\", 'd']\n---\n",
    );
    expect(frontmatter).toEqual({
      kind: "properties",
      properties: [{ key: "tags", value: ["a", "b, c", "d"] }],
    });
  });

  it("shows a flow list it cannot split as raw text", () => {
    const { frontmatter } = splitFrontmatter('---\ntags: [a, "b]\n---\n');
    expect(frontmatter?.kind).toBe("raw");
  });

  it("shows an inline map or a list of maps as raw text", () => {
    expect(splitFrontmatter("---\nmeta: {a: 1}\n---\n").frontmatter?.kind).toBe(
      "raw",
    );
    expect(
      splitFrontmatter("---\nlist:\n  - name: x\n---\n").frontmatter?.kind,
    ).toBe("raw");
  });

  it("drops a trailing comment but keeps a # inside quotes or a word", () => {
    const { frontmatter } = splitFrontmatter(
      '---\na: hello # draft\nb: "x # y" # note\nc: C#\nd: [p, "q # r"] # two\n---\n',
    );
    expect(frontmatter).toEqual({
      kind: "properties",
      properties: [
        { key: "a", value: "hello" },
        { key: "b", value: "x # y" },
        { key: "c", value: "C#" },
        { key: "d", value: ["p", "q # r"] },
      ],
    });
  });

  it("reads a flow list whose quoted item holds a colon", () => {
    const { frontmatter } = splitFrontmatter(
      '---\naliases: ["Project: X", Y]\n---\n',
    );
    expect(frontmatter).toEqual({
      kind: "properties",
      properties: [{ key: "aliases", value: ["Project: X", "Y"] }],
    });
  });

  it("reads a flow list whose unquoted item holds a quote mark", () => {
    const { frontmatter } = splitFrontmatter("---\ntags: [don't, x]\n---\n");
    expect(frontmatter).toEqual({
      kind: "properties",
      properties: [{ key: "tags", value: ["don't", "x"] }],
    });
  });
});
