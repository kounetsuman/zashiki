import { Terminal } from "@xterm/xterm";
import { describe, expect, it } from "vitest";

import {
  findPlace,
  type HistoryPlace,
  rememberedPlace,
  restoreStep,
  SCROLL_RESTORE_WINDOW_MS,
} from "./terminal-scroll-memory.js";

const ROWS = 10;

async function terminal(output: string, cols: number): Promise<Terminal> {
  const term = new Terminal({
    cols,
    rows: ROWS,
    scrollback: 1000,
    allowProposedApi: true,
  });
  await new Promise<void>((resolve) => term.write(output, resolve));
  return term;
}

const paragraph = (n: number): string => `paragraph ${n} `.repeat(6).trimEnd();
const paragraphs = (from: number, to: number): string =>
  Array.from({ length: to - from + 1 }, (_, i) => paragraph(from + i)).join(
    "\r\n",
  );
const textAt = (term: Terminal, y: number): string =>
  term.buffer.active.getLine(y)?.translateToString(true) ?? "";

async function leftAt(
  output: string,
  cols: number,
  text: string,
): Promise<HistoryPlace> {
  const term = await terminal(output, cols);
  const row = Array.from({ length: term.buffer.active.length }, (_, y) =>
    textAt(term, y),
  ).findIndex((line) => line.startsWith(text));
  term.scrollToLine(row);
  const place = rememberedPlace(term.buffer.active, term.cols);
  if (!place) throw new Error("not scrolled back");
  return place;
}

describe("rememberedPlace", () => {
  it("remembers the top row of a viewport scrolled back into the history, with its width", async () => {
    const term = await terminal(paragraphs(1, 40), 80);
    term.scrollToLine(12);
    expect(rememberedPlace(term.buffer.active, term.cols)).toMatchObject({
      row: 12,
      cols: 80,
    });
  });

  it("remembers the very top of the history", async () => {
    const term = await terminal(paragraphs(1, 40), 80);
    term.scrollToTop();
    expect(rememberedPlace(term.buffer.active, term.cols)?.row).toBe(0);
  });

  it("remembers nothing for a viewport on the latest output, so output written while away is shown on return", async () => {
    const term = await terminal(paragraphs(1, 40), 80);
    expect(rememberedPlace(term.buffer.active, term.cols)).toBeNull();
  });

  it("remembers nothing for a full-screen program, which scrolls by itself", async () => {
    const term = await terminal(`${paragraphs(1, 40)}\x1b[?1049h`, 80);
    expect(rememberedPlace(term.buffer.active, term.cols)).toBeNull();
  });
});

describe("findPlace", () => {
  it.each([
    ["narrower", 30],
    ["wider", 200],
  ])("finds the same text at a %s width", async (_, cols) => {
    const place = await leftAt(paragraphs(1, 60), 80, "paragraph 20 ");
    const term = await terminal(paragraphs(1, 60), cols);
    expect(textAt(term, findPlace(term.buffer.active, place))).toMatch(
      /^paragraph 20 /,
    );
  });

  it("finds it with more output written below and rows left behind above", async () => {
    const place = await leftAt(paragraphs(1, 60), 80, "paragraph 20 ");
    const term = await terminal(
      `${"left behind\r\n".repeat(50)}${paragraphs(1, 200)}`,
      50,
    );
    expect(textAt(term, findPlace(term.buffer.active, place))).toMatch(
      /^paragraph 20 /,
    );
  });

  it("keeps the blank rows it was left with at the top", async () => {
    const output = `${paragraphs(1, 20)}\r\n\r\n\r\n${paragraphs(21, 60)}`;
    const left = await terminal(output, 80);
    left.scrollToLine(
      Array.from({ length: 60 }, (_, y) => textAt(left, y)).indexOf("", 1),
    );
    const place = rememberedPlace(left.buffer.active, left.cols);
    if (!place) throw new Error("not scrolled back");
    const term = await terminal(output, 50);
    const row = findPlace(term.buffer.active, place);
    expect([0, 1, 2].map((i) => textAt(term, row + i))).toEqual([
      "",
      "",
      expect.stringMatching(/^paragraph 21 /),
    ]);
  });

  it("goes by rules drawn across the screen being as long as it is wide", async () => {
    const output = (cols: number): string =>
      `${paragraphs(1, 20)}\r\n${"─".repeat(cols)}\r\n${paragraphs(21, 60)}`;
    const place = await leftAt(output(80), 80, "paragraph 20 ");
    const term = await terminal(output(50), 50);
    expect(textAt(term, findPlace(term.buffer.active, place))).toMatch(
      /^paragraph 20 /,
    );
  });

  it("takes the same text about as far in, when it is in the history more than once", async () => {
    const output = `${paragraphs(1, 30)}\r\n`.repeat(3);
    const term = await terminal(output, 80);
    term.scrollToLine(45);
    const place = rememberedPlace(term.buffer.active, term.cols);
    if (!place) throw new Error("not scrolled back");
    const narrow = await terminal(output, 45);
    const { length } = narrow.buffer.active;
    const row = findPlace(narrow.buffer.active, place);
    expect(Math.abs(row / length - place.row / place.length)).toBeLessThan(0.1);
  });

  it("goes by how far in it was when the text is gone", async () => {
    const place = await leftAt(paragraphs(1, 60), 80, "paragraph 30 ");
    const term = await terminal("other output\r\n".repeat(100), 50);
    const { length } = term.buffer.active;
    expect(findPlace(term.buffer.active, place)).toBe(
      Math.round((place.row / place.length) * length),
    );
  });
});

describe("restoreStep", () => {
  it("waits while the replayed history does not reach past the remembered line", () => {
    expect(restoreStep(120, 80, 0)).toBe("wait");
    expect(restoreStep(120, 120, 0)).toBe("wait");
  });

  it("waits while the line is not found yet", () => {
    expect(restoreStep(null, 400, 0)).toBe("wait");
  });

  it("scrolls back once the history reaches past the remembered line", () => {
    expect(restoreStep(120, 121, 0)).toBe("scroll");
  });

  it("waits for a scrollback before restoring the very top (xterm keeps following until scrolled up)", () => {
    expect(restoreStep(0, 0, 0)).toBe("wait");
    expect(restoreStep(0, 1, 0)).toBe("scroll");
  });

  it("gives up once the replay is over without reaching the line, instead of jumping up later", () => {
    expect(restoreStep(120, 80, SCROLL_RESTORE_WINDOW_MS)).toBe("give-up");
    expect(restoreStep(120, 400, SCROLL_RESTORE_WINDOW_MS)).toBe("give-up");
  });
});
