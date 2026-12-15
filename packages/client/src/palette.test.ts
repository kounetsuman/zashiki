import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname);

/** Files where a literal is not a UI color: example text and the color picker's value for a user-set color. */
const ALLOWED = new Set([
  "ui/ReposConfGuide.tsx",
  "ui/OrgAppearanceEditor.tsx",
]);

const COLOR_LITERAL =
  /(?<![\w&.])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])|\b(?:rgba?|hsla?)\(/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    if (!/\.(css|ts|tsx)$/.test(entry.name) || /\.test\./.test(entry.name)) {
      return [];
    }
    return [path];
  });
}

function withoutComments(source: string, file: string): string {
  const blank = (match: string) => match.replace(/[^\n]/g, " ");
  const blocks = source.replace(/\/\*[\s\S]*?\*\//g, blank);
  return file.endsWith(".css")
    ? blocks
    : blocks.replace(
        /(^|[^:\\])\/\/.*$/gm,
        (m, lead: string) => lead + blank(m.slice(lead.length)),
      );
}

function withoutPalette(source: string, file: string): string {
  if (file !== "styles.css") return source;
  return source.replace(/^:root \{[\s\S]*?^\}/m, (m) =>
    m.replace(/[^\n]/g, " "),
  );
}

function colorLiterals(source: string, file: string): string[] {
  const code = withoutPalette(withoutComments(source, file), file);
  return code
    .split("\n")
    .flatMap((line, i) =>
      [...line.matchAll(COLOR_LITERAL)].map((m) => `${file}:${i + 1} ${m[0]}`),
    );
}

describe("palette", () => {
  it("no color literal is written outside the :root palette", () => {
    const found = sourceFiles(SRC)
      .map((path) => relative(SRC, path))
      .filter((file) => !ALLOWED.has(file))
      .flatMap((file) =>
        colorLiterals(readFileSync(join(SRC, file), "utf8"), file),
      );
    expect(found).toEqual([]);
  });

  it("finds literals in rules, inline styles and TS, but not in comments or the palette", () => {
    expect(colorLiterals(".a { color: #fff; }", "x.css")).toEqual([
      "x.css:1 #fff",
    ]);
    expect(colorLiterals("const c = 'rgba(0, 0, 0, 0.5)';", "x.ts")).toEqual([
      "x.ts:1 rgba(",
    ]);
    expect(
      colorLiterals("/* issue #263 */ .a { color: var(--ui-text); }", "x.css"),
    ).toEqual([]);
    expect(colorLiterals("// see #195\nconst a = 1;", "x.ts")).toEqual([]);
    expect(
      colorLiterals(
        ":root {\n  --x: #fff;\n}\n.a { color: #000; }",
        "styles.css",
      ),
    ).toEqual(["styles.css:4 #000"]);
  });
});
