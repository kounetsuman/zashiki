import { Terminal } from "@xterm/xterm";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  codeSpanLinksOn,
  codeSpansOn,
  type StyledRow,
} from "./terminal-code-span.js";

const CODE = "fg:153";

/**
 * A row from text with `[...]` marking the cells drawn in the inline-code color. Wide characters take
 * two cells, the second one empty.
 */
function row(marked: string, cols: number, softWrapped = false): StyledRow {
  const cells: StyledRow["cells"] = [];
  let code = false;
  for (const ch of marked) {
    if (ch === "[") code = true;
    else if (ch === "]") code = false;
    else if (/[　-鿿]/.test(ch)) {
      cells.push({ chars: ch, width: 2, style: code ? CODE : null });
      cells.push({ chars: "", width: 0, style: code ? CODE : null });
    } else cells.push({ chars: ch, width: 1, style: code ? CODE : null });
  }
  while (cells.length < cols) cells.push({ chars: "", width: 1, style: null });
  return { cells, softWrapped };
}

const screen =
  (...rows: StyledRow[]) =>
  (y: number): StyledRow | undefined =>
    rows[y];

describe("codeSpansOn", () => {
  it("finds inline code on a row, with the columns it covers", () => {
    const rowAt = screen(row("  run [pnpm test] now", 40));
    expect(codeSpansOn(rowAt, 0, 40)).toEqual([
      { start: 6, end: 15, text: "pnpm test" },
    ]);
  });

  it("finds each piece of inline code on its own", () => {
    const rowAt = screen(row("  [a.ts] and [b.ts]", 40));
    expect(codeSpansOn(rowAt, 0, 40).map((s) => s.text)).toEqual([
      "a.ts",
      "b.ts",
    ]);
  });

  it("joins a path Claude Code cut at the terminal width, from either of its rows", () => {
    const path = "/tmp/probe/aaaaaaaaaaaaaaaaaaaaaaaaaaaa/shot.png";
    const rowAt = screen(
      row(`  see [${path.slice(0, 24)}]`, 30),
      row(`  [${path.slice(24)}] here`, 30),
    );
    expect(codeSpansOn(rowAt, 0, 30)[0]?.text).toBe(path);
    expect(codeSpansOn(rowAt, 1, 30)[0]).toEqual({
      start: 2,
      end: 2 + path.length - 24,
      text: path,
    });
  });

  it("joins code the terminal itself wrapped", () => {
    const rowAt = screen(row("ab [cdefghi]", 10), row("[jk] l", 10, true));
    expect(codeSpansOn(rowAt, 0, 10)[0]?.text).toBe("cdefghijk");
  });

  it("joins a path wrapped inside a table cell, leaving out the borders and the other cells", () => {
    const path = `/tmp/probe/${"a".repeat(20)}/x.png`;
    const rowAt = screen(
      row(`  │ #1  │ [${path.slice(0, 20)}] │`, 40),
      row(`  │     │ [${path.slice(20)}]${" ".repeat(40 - path.length)} │`, 40),
    );
    expect(codeSpansOn(rowAt, 0, 40)[0]?.text).toBe(path);
    expect(codeSpansOn(rowAt, 1, 40)[0]?.text).toBe(path);
  });

  it("keeps code on the next row apart when the row above did not reach the edge", () => {
    const rowAt = screen(row("  [a.ts]", 30), row("  [b.ts]", 30));
    expect(codeSpansOn(rowAt, 0, 30)[0]?.text).toBe("a.ts");
    expect(codeSpansOn(rowAt, 1, 30)[0]?.text).toBe("b.ts");
  });

  it("keeps code on the next row apart when that row starts with text of its own", () => {
    const rowAt = screen(
      row(`  [${"x".repeat(28)}]`, 30),
      row("  then [y]", 30),
    );
    expect(codeSpansOn(rowAt, 0, 30)[0]?.text).toBe("x".repeat(28));
  });

  it("joins code cut at the edge of a tool's output, short of the terminal width", () => {
    const path = "/tmp/probe/aaaaaaaaaaaaaaaa/x.ts";
    const tool = (r: StyledRow): StyledRow => ({ ...r, inToolOutput: true });
    const rowAt = screen(
      tool(row(`     [${path.slice(0, 20)}]`, 30)),
      tool(row(`     [${path.slice(20)}]`, 30)),
    );
    expect(codeSpansOn(rowAt, 0, 30)[0]?.text).toBe(path);
  });

  it("counts a wide character as two columns", () => {
    const rowAt = screen(row("日本 [語.md]", 20));
    expect(codeSpansOn(rowAt, 0, 20)).toEqual([
      { start: 5, end: 10, text: "語.md" },
    ]);
  });

  it("finds nothing on a row without inline code", () => {
    expect(codeSpansOn(screen(row("plain", 10)), 0, 10)).toEqual([]);
    expect(codeSpansOn(screen(), 0, 10)).toEqual([]);
  });
});

describe("codeSpanLinksOn on a real terminal", () => {
  let term: Terminal | null = null;
  afterEach(() => {
    term?.dispose();
    term = null;
  });

  const write = (t: Terminal, data: string): Promise<void> =>
    new Promise((resolve) => t.write(data, resolve));
  const code = (s: string): string => `\x1b[38;5;153m${s}\x1b[39m`;
  const click = (mods: Partial<MouseEvent>): MouseEvent =>
    ({
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      ...mods,
    }) as MouseEvent;

  const path = `/tmp/probe/${"a".repeat(30)}/shot.png`;
  // A table row as Claude Code prints it, the path cut at the cell's edge, 60 cells wide.
  const tableRow = [
    `  │ #1  │ ${code(path.slice(0, 48))} │`,
    `  │     │ ${code(path.slice(48))}${" ".repeat(48 - path.slice(48).length)} │`,
  ].join("\r\n");

  it("copies the whole path in a table cell on Cmd+click, on either of its rows", async () => {
    term = new Terminal({ cols: 60, rows: 6, allowProposedApi: true });
    await write(term, tableRow);
    const copy = vi.fn();
    const links = [1, 2].map((n) =>
      codeSpanLinksOn(term as Terminal, n, copy, true),
    );
    expect(links.map((l) => l.length)).toEqual([1, 1]);
    expect(links[0]?.[0]?.range).toEqual({
      start: { x: 11, y: 1 },
      end: { x: 58, y: 1 },
    });
    links[1]?.[0]?.activate(click({ metaKey: true }), "");
    expect(copy).toHaveBeenCalledWith(path);
  });

  it("does not copy on a click without Cmd, or with Cmd+Shift", async () => {
    term = new Terminal({ cols: 60, rows: 6, allowProposedApi: true });
    await write(term, tableRow);
    const copy = vi.fn();
    const [link] = codeSpanLinksOn(term, 1, copy, true);
    link?.activate(click({}), "");
    link?.activate(click({ metaKey: true, shiftKey: true }), "");
    expect(copy).not.toHaveBeenCalled();
  });

  it("leaves out default-colored, bold and highlighted text", async () => {
    term = new Terminal({ cols: 60, rows: 6, allowProposedApi: true });
    await write(
      term,
      "plain \x1b[1;38;5;153mbold\x1b[0m \x1b[48;5;236;38;5;153mdiff\x1b[0m",
    );
    expect(codeSpanLinksOn(term, 1, vi.fn(), true)).toEqual([]);
  });

  it("underlines a link on hover only when asked to", async () => {
    term = new Terminal({ cols: 60, rows: 6, allowProposedApi: true });
    await write(term, `see ${code("a.ts")}`);
    expect(codeSpanLinksOn(term, 1, vi.fn(), false)[0]?.decorations).toEqual({
      underline: false,
      pointerCursor: false,
    });
  });
});
