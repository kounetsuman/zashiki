import { Terminal } from "@xterm/xterm";
import { describe, expect, it } from "vitest";
import { splitRepaints } from "./terminal-repaint.js";
import { createReplaySizedWriter } from "./terminal-replay-size.js";

const ROWS = 10;
const ERASE = `\x1b[H${"\x1b[2K\x1b[1B".repeat(ROWS)}\x1b[H`;
const row = (n: number): string => `line ${n}`;
const rows = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, i) => row(from + i));
/** A repaint of `painted`, ending the way Claude Code leaves the cursor: up in its input box. */
const repaint = (painted: string[]): string =>
  `${ERASE}${painted.join("\r\r\n")}\x1b[2A`;

function lines(term: Terminal): string[] {
  const buffer = term.buffer.active;
  return Array.from(
    { length: buffer.length },
    (_, y) => buffer.getLine(y)?.translateToString(true) ?? "",
  );
}

function terminal() {
  const term = new Terminal({
    cols: 40,
    rows: ROWS,
    scrollback: 100,
    allowProposedApi: true,
  });
  const writer = createReplaySizedWriter(term, () => null);
  const write = (chunk: string): Promise<void> =>
    new Promise((resolve) => writer.write(chunk, resolve));
  return { term, write, writer };
}

/** 25 rows written, then the last 4 erased as a UI that has become shorter: rows 16-21 and 4 blank. */
const SHRUNK = `${rows(1, 25).join("\r\n")}\r\x1b[3A\x1b[J`;

describe("a whole-screen repaint", () => {
  it("shows rows it writes again once, when the screen had room below a shorter UI", async () => {
    const { term, write } = terminal();
    await write(SHRUNK);
    await write(repaint(rows(12, 21)));
    expect(lines(term)).toEqual(rows(1, 21));
    expect([term.cols, term.rows]).toEqual([40, ROWS]);
  });

  it("does so wherever the chunks are cut", async () => {
    const painted = repaint(rows(12, 21));
    for (let cut = 1; cut < painted.length; cut += 3) {
      const { term, write } = terminal();
      await Promise.all(
        [SHRUNK, painted.slice(0, cut), painted.slice(cut)].map(write),
      );
      expect(lines(term)).toEqual(rows(1, 21));
    }
  });

  it("does so when its rows are spaced by cursor moves and styled", async () => {
    const { term, write } = terminal();
    await write(SHRUNK);
    const styled = rows(12, 21).map((l) => l.replace(" ", "\x1b[6G\x1b[1m"));
    await write(repaint(styled));
    expect(lines(term)).toEqual(rows(1, 21));
  });

  it("does so after the view became shorter", async () => {
    const { term, write } = terminal();
    await write(rows(1, 25).join("\r\n"));
    term.resize(40, 6);
    const erase = `\x1b[H${"\x1b[2K\x1b[1B".repeat(6)}\x1b[H`;
    await write(`${erase}${rows(18, 23).join("\r\r\n")}\x1b[1A`);
    expect(lines(term)).toEqual(rows(1, 23));
  });

  it("keeps the history when it paints the same screen", async () => {
    const { term, write } = terminal();
    await write(rows(1, 25).join("\r\n"));
    await write(repaint(rows(16, 25)));
    expect(lines(term)).toEqual(rows(1, 25));
  });

  it("keeps the history when it paints something else", async () => {
    const { term, write } = terminal();
    await write(rows(1, 25).join("\r\n"));
    await write(repaint(rows(51, 60)));
    expect(lines(term)).toEqual([...rows(1, 15), ...rows(51, 60)]);
  });

  it("keeps identical rows of history when it paints the same screen of them", async () => {
    const { term, write } = terminal();
    const same = Array<string>(25).fill("same");
    await write(same.join("\r\n"));
    await write(repaint(same.slice(0, ROWS)));
    expect(lines(term)).toEqual(same);
  });

  it("leaves a reader scrolled up on the line they were reading", async () => {
    const { term, write } = terminal();
    await write(SHRUNK);
    term.scrollToLine(3);
    await write(repaint(rows(12, 21)));
    expect(term.buffer.active.viewportY).toBe(3);
  });

  it("is written after a short wait when the rest of it never comes", async () => {
    const { term, write } = terminal();
    await write(SHRUNK);
    await write(`${ERASE}${rows(12, 19).join("\r\r\n")}\r\r\n`);
    expect(lines(term).slice(0, 19)).toEqual(rows(1, 19));
  });

  it("writes nothing more after dispose", async () => {
    const { term, write, writer } = terminal();
    await write("before");
    writer.write(ERASE, () => undefined);
    writer.dispose();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(lines(term)[0]).toBe("before");
  });
});

describe("splitRepaints", () => {
  it("loses no output, whatever it holds back", () => {
    const output = `before${repaint(rows(1, 10))}mid${repaint(rows(2, 11))}after\x1b[H`;
    for (let cut = 0; cut <= output.length; cut++) {
      const first = splitRepaints(output.slice(0, cut), false);
      const second = splitRepaints(first.held + output.slice(cut), true);
      expect(
        [...first.parts, ...second.parts]
          .map((p) => (typeof p === "string" ? p : p.text))
          .join(""),
      ).toBe(output);
    }
  });

  it("holds nothing of ordinary output", () => {
    expect(splitRepaints("text\x1b[31mred\x1b[2K\r\n", false)).toEqual({
      parts: ["text\x1b[31mred\x1b[2K\r\n"],
      held: "",
    });
  });
});
