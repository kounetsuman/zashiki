import { Unicode11Addon } from "@xterm/addon-unicode11";
import { Terminal } from "@xterm/xterm";
import { afterEach, describe, expect, it } from "vitest";

import {
  type CellRow,
  cellAt,
  joinedSelectionOf,
  joinHardWraps,
  type SelectedRow,
  selectedRowsOf,
  tableCellRowsOf,
} from "./terminal-hard-wrap.js";

/** A selection of whole rows, each row as the terminal holds it. */
function rows(...lines: string[]): SelectedRow[] {
  return lines.map((row) => ({
    text: row,
    row,
    end: width(row.trimEnd()),
    softWrapped: false,
    inToolOutput: false,
  }));
}

/** The same, as rows of a tool's output. */
const toolRows = (...lines: string[]): SelectedRow[] =>
  rows(...lines).map((r) => ({ ...r, inToolOutput: true }));

function width(s: string): number {
  return [...s].reduce((w, ch) => w + (/[　-鿿＀-｠]/.test(ch) ? 2 : 1), 0);
}

/** `text` padded with spaces to `cols` cells. */
const fill = (text: string, cols: number): string =>
  text + " ".repeat(Math.max(0, cols - width(text)));

describe("joinHardWraps", () => {
  it("joins a Japanese row cut where the next wide character did not fit", () => {
    const first = `  ${"あ".repeat(9)}`;
    expect(width(first)).toBe(20);
    expect(joinHardWraps(rows(first, "  いう"), 21)).toBe(
      `  ${"あ".repeat(9)}いう`,
    );
  });

  it("joins a long URL cut in the middle without a space", () => {
    const url = "https://example.com/a/very/long/path/that/goes/on";
    const sel = rows(`  ${url.slice(0, 18)}`, `  ${url.slice(18)}`);
    expect(joinHardWraps(sel, 20)).toBe(`  ${url}`);
  });

  it("joins a long command cut in the middle and drops the next row's indent", () => {
    const cmd = "gh api repos/acme/app/pulls/12/comments --paginate";
    const sel = rows(`    ${cmd.slice(0, 26)}`, `    ${cmd.slice(26)}`);
    expect(joinHardWraps(sel, 30)).toBe(`    ${cmd}`);
  });

  it("joins Latin words with a space when the next word did not fit", () => {
    expect(joinHardWraps(rows("  the quick brown", "  foxes jump"), 22)).toBe(
      "  the quick brown foxes jump",
    );
  });

  it("joins with a space when a word filled the row exactly", () => {
    expect(joinHardWraps(rows("  the quick brown", "  fox"), 17)).toBe(
      "  the quick brown fox",
    );
  });

  it("keeps a break where the next word would have fit", () => {
    expect(joinHardWraps(rows("  short", "  line"), 40)).toBe(
      "  short\n  line",
    );
  });

  it("keeps a break between Japanese rows that are not full", () => {
    expect(
      joinHardWraps(rows(`  ${"あ".repeat(15)}`, `  ${"い".repeat(15)}`), 40),
    ).toBe(`  ${"あ".repeat(15)}\n  ${"い".repeat(15)}`);
  });

  it("joins a full row of Japanese with nothing, even where short words meet", () => {
    const first = "  変更をコミットしたら pnpm test を実行し";
    expect(width(first)).toBe(41);
    expect(joinHardWraps(rows(first, "  てください。"), 41)).toBe(
      "  変更をコミットしたら pnpm test を実行してください。",
    );
  });

  it("keeps a break before Japanese when the row above is not full", () => {
    expect(
      joinHardWraps(
        rows(
          "  Run the whole test suite with npm",
          "  テストが通ることを確認する",
        ),
        50,
      ),
    ).toBe("  Run the whole test suite with npm\n  テストが通ることを確認する");
  });

  it("joins with a space an English word moved down after Japanese", () => {
    const first = "  確認するには";
    expect(width(first)).toBe(14);
    expect(joinHardWraps(rows(first, "  pnpm test を実行します"), 18)).toBe(
      "  確認するには pnpm test を実行します",
    );
  });

  it("keeps a break after Japanese where the next word would have fit", () => {
    expect(joinHardWraps(rows("  確認しました", "  pnpm test"), 40)).toBe(
      "  確認しました\n  pnpm test",
    );
  });

  it("keeps a break before a list item, a marker, or an empty row", () => {
    const full = `  ${"x".repeat(18)}`;
    for (const next of [
      "  - item",
      "  * item",
      "  1. item",
      "⏺ text",
      "  ⎿  out",
      "> prompt",
      "",
    ])
      expect(joinHardWraps(rows(full, next), 20)).toBe(`${full}\n${next}`);
  });

  it("keeps the rows of a table drawn with box characters", () => {
    const table = [
      `┌${"─".repeat(18)}┐`,
      `│ ${"a".repeat(16)} │`,
      `└${"─".repeat(18)}┘`,
    ];
    expect(joinHardWraps(rows(...table), 20)).toBe(table.join("\n"));
  });

  it("keeps the rows of a table written with pipes", () => {
    const table = [`| ${"a".repeat(16)} |`, "| b | c |"];
    expect(joinHardWraps(rows(...table), 20)).toBe(table.join("\n"));
  });

  it("joins a shell pipe moved down to the next row", () => {
    expect(
      joinHardWraps(rows("  git log --oneline --graph", "  | head -20"), 28),
    ).toBe("  git log --oneline --graph | head -20");
  });

  it("joins a table row written with pipes that was cut across two rows", () => {
    const row = `| option | ${"d".repeat(30)} |`;
    expect(joinHardWraps(toolRows(row.slice(0, 15), row.slice(15)), 20)).toBe(
      row,
    );
  });

  it("joins rows the terminal itself wrapped as they are", () => {
    const sel: SelectedRow[] = [
      {
        text: "abcdefghij",
        row: "abcdefghij",
        end: 10,
        softWrapped: false,
        inToolOutput: false,
      },
      {
        text: "klm",
        row: "klm",
        end: 3,
        softWrapped: true,
        inToolOutput: false,
      },
    ];
    expect(joinHardWraps(sel, 10)).toBe("abcdefghijklm");
  });

  it("uses the selected part of each row but judges by the whole row", () => {
    const sel: SelectedRow[] = [
      {
        text: "quick brown",
        row: "  the quick brown",
        end: 17,
        softWrapped: false,
        inToolOutput: false,
      },
      {
        text: "  fox",
        row: "  foxes jump",
        end: 12,
        softWrapped: false,
        inToolOutput: false,
      },
    ];
    expect(joinHardWraps(sel, 18)).toBe("quick brown fox");
  });

  it("drops the padding at the end of a row before joining", () => {
    expect(
      joinHardWraps(rows(fill("  the quick brown", 18), "  foxes"), 18),
    ).toBe("  the quick brown foxes");
  });

  it("joins a tool's output cut 5 cells short of the width, without a space", () => {
    const path = "/tmp/work/notes/d616.json";
    const sel = toolRows(
      `  ⎿  cat ${path.slice(0, 16)}`,
      `     ${path.slice(16)}`,
    );
    expect(sel[0]?.end).toBe(25);
    expect(joinHardWraps(sel, 30)).toBe(`  ⎿  cat ${path}`);
  });

  it("keeps a folded output's line count on its own row", () => {
    const full = `     ${"x".repeat(15)}`;
    expect(
      joinHardWraps(toolRows(full, "     … +18 lines (ctrl+o to expand)"), 25),
    ).toBe(`${full}\n     … +18 lines (ctrl+o to expand)`);
  });

  it("keeps a break in a tool's output unless the row was full", () => {
    expect(
      joinHardWraps(
        toolRows(
          "     src/a.ts:1: short",
          "     src/b.ts:2: a-much-longer-match",
        ),
        40,
      ),
    ).toBe("     src/a.ts:1: short\n     src/b.ts:2: a-much-longer-match");
  });

  it("keeps the break before a selection that ends at the start of the next row", () => {
    const url = "https://example.com/a/very/long/path";
    const sel = rows(`  ${url.slice(0, 18)}`, `  ${url.slice(18)}`);
    const last = sel[1] as SelectedRow;
    sel[1] = { ...last, text: "" };
    expect(joinHardWraps(sel, 20)).toBe(`  ${url.slice(0, 18)}\n`);
  });

  it("adds nothing before a selection that ends at the start of a row the terminal wrapped onto", () => {
    const sel: SelectedRow[] = [
      {
        text: "abcdefghij",
        row: "abcdefghij",
        end: 10,
        softWrapped: false,
        inToolOutput: false,
      },
      { text: "", row: "klm", end: 3, softWrapped: true, inToolOutput: false },
    ];
    expect(joinHardWraps(sel, 10)).toBe("abcdefghij");
  });

  it("returns a single row unchanged", () => {
    expect(joinHardWraps(rows("  only"), 20)).toBe("  only");
  });
});

describe("selectedRowsOf", () => {
  /** A stand-in for xterm's buffer, holding `lines` with wide characters taking two cells. */
  function fakeTerm(
    lines: { cells: string[]; isWrapped?: boolean }[],
    selection:
      | { start: { x: number; y: number }; end: { x: number; y: number } }
      | undefined,
    cols: number,
  ) {
    const line = (l: { cells: string[]; isWrapped?: boolean }) => ({
      isWrapped: l.isWrapped ?? false,
      getCell: (x: number) => {
        const ch = l.cells[x] ?? "";
        const wide = /[　-鿿]/.test(ch);
        const tail = x > 0 && /[　-鿿]/.test(l.cells[x - 1] ?? "") && ch === "";
        return {
          getChars: () => ch,
          getWidth: () => (tail ? 0 : wide ? 2 : 1),
        };
      },
      translateToString: (trimRight?: boolean, start = 0, end = cols) => {
        const s = l.cells
          .slice(start, end)
          .map(
            (c, i) =>
              c ||
              (i > 0 && /[　-鿿]/.test(l.cells[start + i - 1] ?? "")
                ? ""
                : " "),
          )
          .join("");
        return trimRight ? s.trimEnd() : s;
      },
    });
    return {
      cols,
      getSelectionPosition: () => selection,
      buffer: {
        active: {
          getLine: (y: number) => (lines[y] ? line(lines[y]) : undefined),
        },
      },
    };
  }
  const cellsOf = (s: string, cols: number): string[] => {
    const out: string[] = [];
    for (const ch of s) {
      out.push(ch);
      if (/[　-鿿]/.test(ch)) out.push("");
    }
    while (out.length < cols) out.push("");
    return out;
  };

  it("collects each selected row with its selected part, whole row and used cells", () => {
    const term = fakeTerm(
      [{ cells: cellsOf("  ab cd", 10) }, { cells: cellsOf("  日本", 10) }],
      { start: { x: 3, y: 0 }, end: { x: 4, y: 1 } },
      10,
    );
    expect(selectedRowsOf(term)).toEqual([
      {
        text: "b cd",
        row: "  ab cd",
        end: 7,
        softWrapped: false,
        inToolOutput: false,
      },
      {
        text: "  日",
        row: "  日本",
        end: 6,
        softWrapped: false,
        inToolOutput: false,
      },
    ]);
  });

  it("marks a row the terminal wrapped onto", () => {
    const term = fakeTerm(
      [
        { cells: cellsOf("abcd", 4) },
        { cells: cellsOf("ef", 4), isWrapped: true },
      ],
      { start: { x: 0, y: 0 }, end: { x: 2, y: 1 } },
      4,
    );
    expect(selectedRowsOf(term)?.map((r) => r.softWrapped)).toEqual([
      false,
      true,
    ]);
  });

  it("tells a tool's output from the rows around it, looking above the selection for its start", () => {
    const term = fakeTerm(
      [
        { cells: cellsOf("⏺ Bash(ls)", 20) },
        { cells: cellsOf("  ⎿  a.ts", 20) },
        { cells: cellsOf("     b.ts", 20) },
        { cells: cellsOf("     c.ts", 20) },
        { cells: cellsOf("", 20) },
        { cells: cellsOf("⏺ done", 20) },
      ],
      { start: { x: 0, y: 2 }, end: { x: 6, y: 5 } },
      20,
    );
    expect(selectedRowsOf(term)?.map((r) => r.inToolOutput)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it("keeps a tool's output going across a blank row, also when looking above the selection", () => {
    const term = fakeTerm(
      [
        { cells: cellsOf("  ⎿  a.ts", 20) },
        { cells: cellsOf("", 20) },
        { cells: cellsOf("     b.ts", 20) },
        { cells: cellsOf("", 20) },
        { cells: cellsOf("     c.ts", 20) },
      ],
      { start: { x: 0, y: 2 }, end: { x: 9, y: 4 } },
      20,
    );
    expect(selectedRowsOf(term)?.map((r) => r.inToolOutput)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("returns null without a selection", () => {
    expect(selectedRowsOf(fakeTerm([], undefined, 10))).toBeNull();
  });

  describe("joinedSelectionOf", () => {
    const url = "https://example.com/a/very/long/path";
    const lines = [
      { cells: cellsOf(`  ${url.slice(0, 18)}`, 20) },
      { cells: cellsOf(`  ${url.slice(18)}`, 20) },
    ];
    const selection = { start: { x: 0, y: 0 }, end: { x: 20, y: 1 } };
    const plain = `  ${url.slice(0, 18)}\n  ${url.slice(18)}`;

    it("joins the plain selection", () => {
      const term = {
        ...fakeTerm(lines, selection, 20),
        getSelection: () => plain,
      };
      expect(joinedSelectionOf(term, plain)).toBe(`  ${url}`);
    });

    it("leaves a column selection alone", () => {
      const column = `${url.slice(5, 10)}\n${url.slice(23, 28)}`;
      const term = {
        ...fakeTerm(lines, selection, 20),
        getSelection: () => column,
      };
      expect(joinedSelectionOf(term, column)).toBeNull();
    });

    it("leaves a link that was already copied whole", () => {
      const term = {
        ...fakeTerm(lines, selection, 20),
        getSelection: () => plain,
      };
      expect(joinedSelectionOf(term, url)).toBeNull();
    });

    it("keeps only the table cell the selection starts in", () => {
      const rows = table.slice(3, 5);
      const cols = 100;
      const end = rowEnd(rows[1]);
      const copied = `${rows[0]?.slice(pathStart)}\n${rows[1]?.slice(0, end)}`;
      const term = {
        ...fakeTerm(
          rows.map((r) => ({ cells: cellsOf(r, cols) })),
          { start: { x: pathStart, y: 0 }, end: { x: end, y: 1 } },
          cols,
        ),
        getSelection: () => copied,
      };
      expect(joinedSelectionOf(term, copied)).toBe(path);
    });
  });
});

const path = `/tmp/probe/${"a".repeat(40)}/${"b".repeat(40)}/shot.png`;

/** A two-column table as Claude Code draws it 100 cells wide, with `path` cut at the cell's edge. */
const table = [
  "  ┌─────┬────────────────────────────────────────────────────────────────────────────────────────┐",
  "  │ PR  │                                         Image                                          │",
  "  ├─────┼────────────────────────────────────────────────────────────────────────────────────────┤",
  `  │ #1  │ ${path.slice(0, 86)} │`,
  `  │     │ ${path.slice(86).padEnd(86)} │`,
  "  └─────┴────────────────────────────────────────────────────────────────────────────────────────┘",
];
const pathStart = table[3]?.indexOf("/") ?? -1;
const rowEnd = (row: string | undefined): number => row?.length ?? 0;

/** A row by its cells, a wide character taking two. */
function cellRow(text: string | undefined): CellRow {
  const cells: CellRow = [];
  for (const ch of text ?? "") {
    cells.push(ch);
    if (/[　-鿿]/.test(ch)) cells.push("");
  }
  return cells;
}

describe("cellAt", () => {
  it("finds the borders around a column of a table row", () => {
    expect(cellAt(cellRow(table[3]), pathStart)).toEqual({
      left: 8,
      right: 97,
    });
  });

  it("takes the cell to the right of a border", () => {
    expect(cellAt(cellRow(table[3]), 8)).toEqual({ left: 8, right: 97 });
  });

  it("counts a wide character as two columns", () => {
    expect(cellAt(cellRow("│ 名前 │ x │"), 8)).toEqual({ left: 7, right: 11 });
  });

  it("is null outside a table row", () => {
    expect(cellAt(cellRow("  - a list item │ with a bar"), 4)).toBeNull();
    expect(cellAt(cellRow(table[2]), 10)).toBeNull();
    expect(cellAt(cellRow("     │   │   ├── a.ts"), 5)).toBeNull();
  });
});

describe("tableCellRowsOf", () => {
  const joinedCell = (rows: string[], start: number, end: number) => {
    const cell = tableCellRowsOf(rows.map(cellRow), start, end);
    return cell === null ? null : joinHardWraps(cell.rows, cell.cols).trim();
  };

  it("joins a path cut at the edge of its cell, leaving out borders and the other cells", () => {
    expect(joinedCell(table.slice(3, 5), pathStart, rowEnd(table[4]))).toBe(
      path,
    );
  });

  it("keeps only the selected part of the first and last rows", () => {
    expect(joinedCell(table.slice(3, 5), pathStart + 5, 20)).toBe(
      path.slice(5, 86 + 20 - 10),
    );
  });

  it("joins words that moved down with a space", () => {
    const rows = ["│ a │ the quick brown │", `│   │ ${"fox".padEnd(15)} │`];
    expect(joinedCell(rows, 6, rowEnd(rows[1]))).toBe("the quick brown fox");
  });

  it("keeps a space between words a centered cell moved down", () => {
    const rows = ["│ alpha beta │", "│   gamma    │"];
    expect(joinedCell(rows, 2, rowEnd(rows[1]))).toBe("alpha beta gamma");
  });

  it("ends at the cell's last row when the drag runs on onto the rule below or a blank row", () => {
    expect(joinedCell(table.slice(3, 6), pathStart, 4)).toBe(path);
    expect(joinedCell([...table.slice(3, 5), ""], pathStart, 0)).toBe(path);
  });

  it("is null when the selection goes on into the next table row or out of the table", () => {
    const twoRows = [...table.slice(3, 5), table[2] ?? "", table[3] ?? ""];
    expect(joinedCell(twoRows, pathStart, 20)).toBeNull();
    expect(joinedCell([table[4] ?? "", "after the table"], 10, 5)).toBeNull();
  });

  it("is null when a row's borders do not line up with the first row's", () => {
    expect(joinedCell(["│ a │ bc │", "│ ab │ c │"], 6, 9)).toBeNull();
  });

  it("is null for a single row", () => {
    expect(joinedCell(table.slice(3, 4), pathStart, 98)).toBeNull();
  });
});

describe("joinedSelectionOf on a real terminal", () => {
  let term: Terminal | null = null;
  afterEach(() => {
    term?.dispose();
    term = null;
  });

  async function terminalShowing(rows: string[], cols: number) {
    const t = new Terminal({ cols, rows: 8, allowProposedApi: true });
    t.loadAddon(new Unicode11Addon());
    t.unicode.activeVersion = "11";
    await new Promise<void>((resolve) => t.write(rows.join("\r\n"), resolve));
    term = t;
    return t;
  }

  /** The terminal with a selection from `start` on the first row to the end of the second one. */
  function selecting(t: Terminal, start: number) {
    const line = (y: number) => t.buffer.active.getLine(y);
    const end = t.cols;
    const copied = `${line(0)?.translateToString(true, start)}\n${line(1)?.translateToString(true, 0, end)}`;
    return {
      cols: t.cols,
      buffer: t.buffer,
      getSelectionPosition: () => ({
        start: { x: start, y: 0 },
        end: { x: end, y: 1 },
      }),
      getSelection: () => copied,
    };
  }

  it("finds the cell after an emoji the terminal draws two cells wide", async () => {
    const shown = [
      `│ ✅ │ ${path.slice(0, 50)} │`,
      `│    │ ${path.slice(50, 100).padEnd(50)} │`,
    ];
    const t = await terminalShowing(shown, 60);
    const selected = selecting(t, 7);
    expect(joinedSelectionOf(selected, selected.getSelection())).toBe(
      path.slice(0, 100),
    );
  });

  it("leaves a tree drawn with bars to the plain join", async () => {
    const t = await terminalShowing(
      ["     │   │   ├── a.ts", "     │   │   └── b.ts"],
      30,
    );
    const selected = selecting(t, 5);
    expect(joinedSelectionOf(selected, selected.getSelection())).not.toBe("");
  });
});
