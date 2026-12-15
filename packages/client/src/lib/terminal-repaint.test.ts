import { Terminal } from "@xterm/xterm";
import { describe, expect, it, vi } from "vitest";
import { splitRepaints } from "./terminal-repaint.js";
import { createReplayWriter, RESTORE_START } from "./terminal-replay.js";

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
  const writer = createReplayWriter(term);
  const write = (chunk: string): Promise<void> =>
    new Promise((resolve) => writer.write(chunk, resolve));
  return { term, write, writer };
}

/** The buffer's lines, each wrapped row joined to the one it continues, without trailing blank lines. */
function logicalLines(term: Terminal): string[] {
  const buffer = term.buffer.active;
  const out: string[] = [];
  for (let y = 0; y < buffer.length; y++) {
    const line = buffer.getLine(y);
    const text = line?.translateToString(true) ?? "";
    if (line?.isWrapped && out.length > 0) out[out.length - 1] += text;
    else out.push(text);
  }
  while (out.at(-1) === "") out.pop();
  return out;
}

const count = (all: string[], one: string): number =>
  all.filter((line) => line === one).length;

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

  it("shows its rows once when replayed on a taller terminal than it was painted for", async () => {
    const term = new Terminal({
      cols: 40,
      rows: ROWS * 2,
      scrollback: 100,
      allowProposedApi: true,
    });
    const writer = createReplayWriter(term);
    const write = (chunk: string): Promise<void> =>
      new Promise((resolve) => writer.write(chunk, resolve));
    await write(
      `${RESTORE_START}${SHRUNK}${repaint(rows(12, 21))}\x1b]7790;end\x07`,
    );
    const shown = logicalLines(term);
    for (const line of rows(1, 21)) expect(count(shown, line)).toBe(1);
  });

  it("keeps the rows below what it erases on a taller terminal whose top line wraps across the screen's top", async () => {
    const term = new Terminal({
      cols: 20,
      rows: ROWS * 2,
      scrollback: 100,
      allowProposedApi: true,
    });
    const writer = createReplayWriter(term);
    const write = (chunk: string): Promise<void> =>
      new Promise((resolve) => writer.write(chunk, resolve));
    const wrapping = `wrapping ${"x".repeat(20)}`;
    const after = Array.from({ length: 18 }, (_, i) => `after ${i + 1}`);
    await write([...rows(1, 5), wrapping, ...after, "tail"].join("\r\n"));
    const { baseY } = term.buffer.active;
    expect(term.buffer.active.getLine(baseY)?.isWrapped).toBe(true);
    await write(repaint([wrapping, ...after.slice(0, 3)]));
    expect(logicalLines(term)).toContain("tail");
  });

  it("shows its rows once when replayed narrower than it was painted at", async () => {
    const long = (from: number, to: number): string[] =>
      rows(from, to).map((line) => `${line} ${"x".repeat(24)}`);
    const term = new Terminal({
      cols: 20,
      rows: ROWS,
      scrollback: 100,
      allowProposedApi: true,
    });
    const writer = createReplayWriter(term);
    const write = (chunk: string): Promise<void> =>
      new Promise((resolve) => writer.write(chunk, resolve));
    await write(
      `${RESTORE_START}${long(1, 25).join("\r\n")}\r\x1b[3A\x1b[J${repaint(long(12, 21))}\x1b]7790;end\x07`,
    );
    const shown = logicalLines(term);
    for (const line of long(1, 21)) expect(count(shown, line)).toBe(1);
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

  it("keeps a row of history that only happens to match the repaint's first row", async () => {
    const { term, write } = terminal();
    await write([...rows(1, 14), "}", ...rows(16, 25)].join("\r\n"));
    await write(repaint(["}", ...rows(51, 59)]));
    expect(lines(term)).toEqual([...rows(1, 14), "}", "}", ...rows(51, 59)]);
  });

  it("keeps identical rows of history when one more arrives", async () => {
    const { term, write } = terminal();
    const ui = (n: number): string[] => ["spinner", ...rows(1, n)];
    const before = [...rows(1, 5), ...Array<string>(5).fill("ok"), ...ui(5)];
    await write(before.join("\r\n"));
    await write(repaint([...Array<string>(5).fill("ok"), ...ui(4)]));
    expect(lines(term).filter((l) => l === "ok")).toHaveLength(6);
  });

  it("keeps what it does not erase, painted for a shorter view", async () => {
    const { term, write } = terminal();
    await write(SHRUNK);
    term.resize(40, ROWS + 2);
    await write("\x1b[12;1Hbottom");
    await write(repaint(rows(12, 21)));
    expect(lines(term).at(-1)).toBe("bottom");
  });

  it("takes no rows back, and loses no output, once the view is resized after they were counted", async () => {
    for (const size of [
      { cols: 40, rows: ROWS + 3 },
      { cols: 40, rows: ROWS - 3 },
      { cols: 40, rows: 4 },
      { cols: 20, rows: 5 },
    ]) {
      const term = new Terminal({
        cols: 40,
        rows: ROWS,
        scrollback: 100,
        allowProposedApi: true,
      });
      const resize = vi.spyOn(term, "resize");
      const writer = createReplayWriter(term, undefined, undefined, undefined, {
        pullBack: (run) => {
          term.resize(size.cols, size.rows);
          run();
        },
      });
      const write = (chunk: string): Promise<void> =>
        new Promise((resolve) => writer.write(chunk, resolve));
      await write(SHRUNK);
      await write(repaint(rows(12, 21)));
      expect(resize).toHaveBeenCalledTimes(1);
      const shown = lines(term);
      for (const line of rows(1, 21)) expect(shown).toContain(line);
    }
  });

  it("stops taking rows back in steps once the live terminal is being read", async () => {
    const long = (from: number, to: number): string[] =>
      rows(from, to).map((line) => `${line} ${"x".repeat(24)}`);
    for (const startReading of [
      (term: Terminal) => term.scrollLines(-3),
      (term: Terminal) => {
        vi.spyOn(term, "hasSelection").mockReturnValue(true);
      },
    ]) {
      const term = new Terminal({
        cols: 20,
        rows: ROWS,
        scrollback: 100,
        allowProposedApi: true,
      });
      const resize = vi.spyOn(term, "resize");
      let steps = 0;
      const seen: number[] = [];
      const writer = createReplayWriter(term, undefined, undefined, undefined, {
        pullBack: (run) => {
          steps += 1;
          if (steps === 2) seen.push(term.buffer.active.viewportY);
          run();
          if (steps === 1) startReading(term);
          else seen.push(term.buffer.active.viewportY);
        },
      });
      const write = (chunk: string): Promise<void> =>
        new Promise((resolve) => writer.write(chunk, resolve));
      await write(`${long(1, 25).join("\r\n")}\r\x1b[3A\x1b[J`);
      await write(repaint(long(12, 21)));
      expect(steps).toBeGreaterThanOrEqual(2);
      expect(resize).toHaveBeenCalledTimes(2);
      expect(seen[1]).toBe(seen[0]);
    }
  });

  it("leaves the view and the selection alone while the history is being read", async () => {
    const reading = terminal();
    await reading.write(SHRUNK);
    reading.term.scrollToLine(3);
    await reading.write(repaint(rows(12, 21)));
    expect(reading.term.buffer.active.viewportY).toBe(3);

    const selecting = terminal();
    await selecting.write(SHRUNK);
    vi.spyOn(selecting.term, "hasSelection").mockReturnValue(true);
    await selecting.write(repaint(rows(12, 21)));
    expect(lines(selecting.term)).toHaveLength(25);
  });

  it("shows its rows once in a replay, wherever the view was left scrolled", async () => {
    const { term, write } = terminal();
    await write(rows(1, 25).join("\r\n"));
    term.scrollToLine(0);
    await write(
      `${RESTORE_START}${SHRUNK}${repaint(rows(12, 21))}\x1b]7790;end\x07`,
    );
    expect(lines(term)).toEqual(rows(1, 21));
  });

  it("is replayed without a timer of its own when it repeats nothing", async () => {
    const { write } = terminal();
    const start = performance.now();
    await write(rows(1, 25).join("\r\n") + repaint(rows(16, 25)).repeat(300));
    expect(performance.now() - start).toBeLessThan(600);
  });

  it("runs the done of a chunk held back before the end of the replay it is in", async () => {
    const term = new Terminal({ cols: 40, rows: ROWS, allowProposedApi: true });
    const order: string[] = [];
    const writer = createReplayWriter(term, () => order.push("replay end"));
    await new Promise<void>((resolve) => {
      writer.write(`${RESTORE_START}${ERASE}row`, () => order.push("held"));
      writer.write("\x1b]7790;end\x07", () => {
        order.push("last");
        resolve();
      });
    });
    expect(order).toEqual(["held", "replay end", "last"]);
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
