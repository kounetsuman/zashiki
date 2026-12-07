import { describe, expect, it } from "vitest";

import {
  captureScreen,
  dimmedEcho,
  paintScreen,
  type SnapshotBuffer,
  type SnapshotCell,
} from "./terminal-screen-snapshot.js";

type Style = Partial<{
  bold: boolean;
  dim: boolean;
  inverse: boolean;
  fgPalette: number;
  fgRGB: number;
  bgPalette: number;
}>;

function cell(chars: string, style: Style = {}, width = 1): SnapshotCell {
  return {
    getChars: () => chars,
    getWidth: () => width,
    isFgRGB: () => style.fgRGB !== undefined,
    isFgPalette: () => style.fgPalette !== undefined,
    getFgColor: () => style.fgRGB ?? style.fgPalette ?? 0,
    isBgRGB: () => false,
    isBgPalette: () => style.bgPalette !== undefined,
    getBgColor: () => style.bgPalette ?? 0,
    isBold: () => (style.bold ? 1 : 0),
    isDim: () => (style.dim ? 1 : 0),
    isItalic: () => 0,
    isUnderline: () => 0,
    isInverse: () => (style.inverse ? 1 : 0),
    isInvisible: () => 0,
    isStrikethrough: () => 0,
  };
}

function buffer(
  lines: SnapshotCell[][],
  view: {
    viewportY?: number;
    baseY?: number;
    cursorX?: number;
    cursorY?: number;
  } = {},
): SnapshotBuffer {
  return {
    viewportY: view.viewportY ?? 0,
    baseY: view.baseY ?? 0,
    cursorX: view.cursorX ?? 0,
    cursorY: view.cursorY ?? 0,
    getLine: (y) => {
      const cells = lines[y];
      if (!cells) return undefined;
      return { length: cells.length, getCell: (x) => cells[x] };
    },
  };
}

const text = (s: string, style?: Style): SnapshotCell[] =>
  [...s].map((c) => cell(c, style));

describe("captureScreen", () => {
  it("captures the rows the viewport shows, not the ones scrolled past", () => {
    const b = buffer([text("old"), text("one"), text("two")], {
      viewportY: 1,
      baseY: 1,
    });
    expect(captureScreen(b, 10, 2).rows).toEqual(["one", "two"]);
  });

  it("keeps colors and attributes, resetting where they end", () => {
    const b = buffer([
      [...text("ok", { fgPalette: 2, bold: true }), ...text(" done")],
    ]);
    expect(captureScreen(b, 10, 1).rows[0]).toBe("\x1b[0;1;32mok\x1b[0m done");
  });

  it("writes bright, 256-color and true-color foregrounds and palette backgrounds", () => {
    const b = buffer([
      [
        cell("a", { fgPalette: 9 }),
        cell("b", { fgPalette: 200 }),
        cell("c", { fgRGB: 0x112233 }),
        cell("d", { bgPalette: 4 }),
      ],
    ]);
    expect(captureScreen(b, 10, 1).rows[0]).toBe(
      "\x1b[0;91ma\x1b[0;38;5;200mb\x1b[0;38;2;17;34;51mc\x1b[0;44md\x1b[0m",
    );
  });

  it("drops trailing blanks and skips the second half of a wide character", () => {
    const b = buffer([[cell("日", {}, 2), cell("", {}, 0), ...text("x   ")]]);
    expect(captureScreen(b, 10, 1).rows[0]).toBe("日x");
  });

  it("keeps a styled blank, such as an inverse cursor block drawn by the program", () => {
    const b = buffer([[...text(">"), cell(" ", { inverse: true })]]);
    expect(captureScreen(b, 10, 1).rows[0]).toBe(">\x1b[0;7m \x1b[0m");
  });

  it("cuts a row at the terminal width", () => {
    expect(captureScreen(buffer([text("abcdef")]), 3, 1).rows[0]).toBe("abc");
  });

  it("leaves rows past the end of the buffer empty", () => {
    expect(captureScreen(buffer([text("a")]), 10, 3).rows).toEqual([
      "a",
      "",
      "",
    ]);
  });

  it("keeps the cursor when the viewport shows it", () => {
    const b = buffer([text("> ")], { cursorX: 2, cursorY: 0 });
    expect(captureScreen(b, 10, 1).cursor).toEqual({ x: 2, y: 0 });
  });

  it("drops the cursor when the viewport was scrolled away from it", () => {
    const b = buffer([text("a"), text("b")], { viewportY: 0, baseY: 1 });
    expect(captureScreen(b, 10, 1).cursor).toBeNull();
  });
});

describe("paintScreen", () => {
  it("clears the terminal, places every non-empty row, and moves the cursor back", () => {
    expect(
      paintScreen({ cols: 3, rows: ["a", "", "c"], cursor: { x: 1, y: 2 } }),
    ).toBe(
      "\x1b[0m\x1b[?25l\x1b[H\x1b[2J\x1b[3J\x1b[1;1Ha\x1b[3;1Hc\x1b[0m\x1b[3;2H",
    );
  });

  it("leaves the cursor at the top when there was none on screen", () => {
    expect(paintScreen({ cols: 1, rows: ["a"], cursor: null })).toBe(
      "\x1b[0m\x1b[?25l\x1b[H\x1b[2J\x1b[3J\x1b[1;1Ha\x1b[0m",
    );
  });
});

describe("dimmedEcho", () => {
  it("draws typed text dimmed", () => {
    expect(dimmedEcho("abc")).toBe("\x1b[2mabc\x1b[22m");
  });

  it("drops control keys and escape sequences, which have nothing to draw", () => {
    expect(dimmedEcho("a\r\x7f\x1b[Ab\x1bOc")).toBe("\x1b[2mab\x1b[22m");
  });

  it("draws nothing for input with nothing printable", () => {
    expect(dimmedEcho("\r")).toBe("");
  });
});
