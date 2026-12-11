import { Terminal } from "@xterm/xterm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createReplayMarkerSplitter,
  createReplaySizedWriter,
  parseReplayMarker,
} from "./terminal-replay-size.js";

const SIZE_40x10 = "\x1b]7790;size;40;10\x07";
const END = "\x1b]7790;end\x07";
// The bytes pty_host's current_screen_marker_is_the_sequence_the_client_reads writes.
const SCREEN = "\x1b]7790;screen;80;24;sess-1;G1sxbWhpBw==\x07";
const SCREEN_MARKER = {
  kind: "screen",
  cockpitTerminalId: "sess-1",
  size: { cols: 80, rows: 24 },
  contents: "\x1b[1mhi\x07",
};
const RESTORE = "\x1b[?1049l\x1b[H\x1b[2J\x1b[3J";
// A one-row status line redrawn the way Claude Code does it: erase the rows it took, then rewrite.
const REDRAWN_STATUS = `keep\r\n${"A".repeat(30)}\x1b[2K\x1b[Gdone\r\n`;

function lines(term: Terminal): string[] {
  const out: string[] = [];
  for (let y = 0; y < term.buffer.active.length; y++) {
    out.push(term.buffer.active.getLine(y)?.translateToString(true) ?? "");
  }
  return out.filter((l) => l !== "");
}

function replay(
  term: Terminal,
  chunks: string[],
  ownSize: () => { cols: number; rows: number } | null,
): Promise<void> {
  const writer = createReplaySizedWriter(term, ownSize);
  return Promise.all(
    chunks.map((c) => new Promise<void>((resolve) => writer.write(c, resolve))),
  ).then(() => undefined);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function recordedWriter(
  term: Terminal,
  ownSize: () => { cols: number; rows: number } | null,
) {
  const written: (string | Uint8Array)[] = [];
  const writer = createReplaySizedWriter(
    Object.assign(Object.create(term) as Terminal, {
      write: (d: string | Uint8Array, cb?: () => void) => {
        written.push(d);
        term.write(d, cb);
      },
      resize: (cols: number, rows: number) => term.resize(cols, rows),
    }),
    ownSize,
  );
  return { writer, written };
}

/** A terminal whose writes call back only when the test says so, oldest first. */
function manualTerm() {
  const written: string[] = [];
  const callbacks: (() => void)[] = [];
  const term = {
    write: (d: string, cb?: () => void) => {
      written.push(d);
      callbacks.push(cb ?? (() => undefined));
    },
    resize: (_cols: number, _rows: number): void => undefined,
  } as unknown as Terminal;
  return { term, written, callBack: () => callbacks.shift()?.() };
}

/** Collects what the writer reports on a later microtask, instead of letting it fail the test run. */
function catchReportedErrors(): unknown[] {
  const errors: unknown[] = [];
  vi.stubGlobal("queueMicrotask", (fn: () => void) =>
    Promise.resolve()
      .then(fn)
      .catch((e) => errors.push(e)),
  );
  return errors;
}

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 50 && !condition(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("parseReplayMarker", () => {
  it("reads the sequences the server writes (pty_host size_markers_are_the_sequences_the_client_reads)", () => {
    expect(parseReplayMarker("size;132;40")).toEqual({
      kind: "size",
      size: { cols: 132, rows: 40 },
    });
    expect(parseReplayMarker("end")).toEqual({ kind: "end" });
    expect(parseReplayMarker("end;sess-1")).toEqual({
      kind: "end",
      cockpitTerminalId: "sess-1",
    });
  });

  it("reads a current screen, decoding what it shows (pty_host current_screen_marker_is_the_sequence_the_client_reads)", () => {
    expect(parseReplayMarker(SCREEN.slice(7, -1))).toEqual(SCREEN_MARKER);
    expect(
      parseReplayMarker(
        `screen;80;24;a;${btoa(String.fromCharCode(0xe3, 0x81, 0x82))}`,
      ),
    ).toMatchObject({ contents: "あ" });
  });

  it("ignores a current screen it cannot read", () => {
    expect(parseReplayMarker("screen;80;24;sess-1;***")).toBeNull();
    expect(parseReplayMarker("screen;0;0;sess-1;YQ==")).toBeNull();
    expect(parseReplayMarker("screen;80;24;;YQ==")).toBeNull();
  });

  it("ignores anything else, and sizes no screen could have", () => {
    expect(parseReplayMarker("size;132")).toBeNull();
    expect(parseReplayMarker("size;0;0")).toBeNull();
    expect(parseReplayMarker("size;a;b")).toBeNull();
    expect(parseReplayMarker("size;60000;60000")).toBeNull();
    expect(parseReplayMarker("other")).toBeNull();
    expect(parseReplayMarker("end;")).toBeNull();
    expect(parseReplayMarker("end;a b")).toBeNull();
  });
});

describe("createReplayMarkerSplitter", () => {
  const size = { kind: "size", size: { cols: 40, rows: 10 } };

  it("separates markers from the output around them within a restore", () => {
    const split = createReplayMarkerSplitter();
    expect(split(`${RESTORE}a${SIZE_40x10}b${END}c`)).toEqual([
      RESTORE,
      "a",
      size,
      "b",
      { kind: "end" },
      "c",
    ]);
  });

  it("leaves marker bytes alone outside a restore", () => {
    const split = createReplayMarkerSplitter();
    expect(split(`a${SIZE_40x10}b`)).toEqual([`a${SIZE_40x10}b`]);
    expect(split(`${RESTORE}x${END}y${SIZE_40x10}`)).toEqual([
      RESTORE,
      "x",
      { kind: "end" },
      `y${SIZE_40x10}`,
    ]);
  });

  it("holds nothing back outside a restore", () => {
    const split = createReplayMarkerSplitter();
    expect(split("a\x1b]77")).toEqual(["a\x1b]77"]);
  });

  it("holds a marker cut across chunks until the rest arrives", () => {
    const split = createReplayMarkerSplitter();
    expect(split(`${RESTORE}a\x1b]77`)).toEqual([RESTORE, "a"]);
    expect(split("90;size;40")).toEqual([]);
    expect(split(";10\x07b")).toEqual([size, "b"]);
  });

  it("passes other escape sequences through untouched", () => {
    const split = createReplayMarkerSplitter();
    expect(split(`${RESTORE}\x1b]0;title\x07\x1b[2Kx`)).toEqual([
      RESTORE,
      "\x1b]0;title\x07\x1b[2Kx",
    ]);
  });

  it("drops an unreadable marker", () => {
    const split = createReplayMarkerSplitter();
    expect(split(`${RESTORE}a\x1b]7790;bogus\x07b`)).toEqual([
      RESTORE,
      "a",
      "b",
    ]);
  });

  it("reads a current screen longer than the other markers, also when cut across chunks", () => {
    const big = `\x1b]7790;screen;80;24;sess-1;${btoa("x".repeat(3000))}\x07`;
    const split = createReplayMarkerSplitter();
    expect(split(`${RESTORE}${big.slice(0, 1000)}`)).toEqual([RESTORE]);
    expect(split(`${big.slice(1000)}a`)).toEqual([
      { ...SCREEN_MARKER, contents: "x".repeat(3000) },
      "a",
    ]);
  });

  it("reads a current screen only right after the restore start, so replayed output cannot hold back the replay", () => {
    const split = createReplayMarkerSplitter();
    const echoed = `\x1b]7790;screen;80;24;sess-1;${"x".repeat(100)}`;
    expect(split(`${RESTORE}a${echoed}`).join("")).toBe(`${RESTORE}a${echoed}`);
    const later = createReplayMarkerSplitter();
    expect(later(`${RESTORE}a${SCREEN}b`)).toEqual([RESTORE, "a", "b"]);
  });

  it("reads the current screen of a restore that starts before the previous one ended", () => {
    const big = `\x1b]7790;screen;80;24;sess-1;${btoa("x".repeat(3000))}\x07`;
    const split = createReplayMarkerSplitter();
    split(`${RESTORE}a$ ls`);
    expect(split(`${RESTORE}${big}b`)).toEqual([
      RESTORE,
      { ...SCREEN_MARKER, contents: "x".repeat(3000) },
      "b",
    ]);
  });

  it("keeps the output of an OSC 7790 longer than any marker, terminated or not", () => {
    const split = createReplayMarkerSplitter();
    const long = "x".repeat(80);
    expect(split(`${RESTORE}\x1b]7790;${long}`).join("")).toBe(
      `${RESTORE}\x1b]7790;${long}`,
    );
    const later = createReplayMarkerSplitter();
    expect(later(`${RESTORE}\x1b]7790;abc`)).toEqual([RESTORE]);
    expect(later(`${long}\x07`).join("")).toBe(`\x1b]7790;abc${long}\x07`);
  });
});

describe("createReplaySizedWriter", () => {
  it("without markers, output written at another width leaves a redrawn row behind", async () => {
    const term = new Terminal({ cols: 20, rows: 10 });
    await replay(term, [RESTORE + REDRAWN_STATUS], () => null);
    expect(lines(term)).toEqual(["keep", "A".repeat(20), "done"]);
  });

  it("rebuilds output at the width it was written at, as a live terminal showed it", async () => {
    const term = new Terminal({ cols: 20, rows: 10 });
    await replay(term, [RESTORE + SIZE_40x10 + REDRAWN_STATUS], () => null);
    expect(lines(term)).toEqual(["keep", "done"]);
  });

  it("rebuilds the same way when the marker is split across chunks", async () => {
    const term = new Terminal({ cols: 20, rows: 10 });
    const whole = RESTORE + SIZE_40x10 + REDRAWN_STATUS;
    const cut = RESTORE.length + 9;
    await replay(term, [whole.slice(0, cut), whole.slice(cut)], () => null);
    expect(lines(term)).toEqual(["keep", "done"]);
  });

  it("returns to the view's own size when the replay ends", async () => {
    const term = new Terminal({ cols: 20, rows: 10 });
    await replay(term, [RESTORE + SIZE_40x10 + REDRAWN_STATUS + END], () => ({
      cols: 25,
      rows: 12,
    }));
    expect([term.cols, term.rows]).toEqual([25, 12]);
    expect(lines(term)).toEqual(["keep", "done"]);
  });

  it("reports the end of a replay once its history is written and the view is back at its own size", async () => {
    const term = new Terminal({ cols: 20, rows: 10 });
    const seen: string[] = [];
    const writer = createReplaySizedWriter(
      term,
      () => ({ cols: 25, rows: 12 }),
      () => seen.push(`end at ${term.cols}x${term.rows}: ${lines(term)}`),
    );
    await new Promise<void>((resolve) =>
      writer.write(RESTORE + SIZE_40x10 + REDRAWN_STATUS + END, resolve),
    );
    expect(seen).toEqual(["end at 25x12: keep,done"]);
  });

  it("reports which Cockpit Terminal the server says it replayed", async () => {
    const term = new Terminal({ cols: 20, rows: 10 });
    const onEnd = vi.fn();
    const writer = createReplaySizedWriter(term, () => null, onEnd);
    await new Promise<void>((resolve) =>
      writer.write(`${RESTORE}x\x1b]7790;end;sess-2\x07`, resolve),
    );
    expect(onEnd).toHaveBeenCalledWith("sess-2");
  });

  it("reports the start of a replay once per end, a replay cut off by the next one counting as the same", () => {
    const { term } = manualTerm();
    const onStart = vi.fn();
    const writer = createReplaySizedWriter(
      term,
      () => null,
      () => undefined,
      () => undefined,
      onStart,
    );
    writer.write(`${RESTORE}cut off`, () => undefined);
    writer.write(`${RESTORE}again`, () => undefined);
    expect(onStart).toHaveBeenCalledTimes(1);
    writer.write(`${END}${RESTORE}next`, () => undefined);
    expect(onStart).toHaveBeenCalledTimes(2);
  });

  it("hands over a current screen as soon as it arrives, without writing it or waiting for the replay", () => {
    const { term, written } = manualTerm();
    const onScreen = vi.fn();
    const writer = createReplaySizedWriter(
      term,
      () => null,
      () => undefined,
      onScreen,
    );
    writer.write(`${RESTORE}${SCREEN}`, () => undefined);
    writer.write("history", () => undefined);
    expect(onScreen).toHaveBeenCalledWith(SCREEN_MARKER);
    expect(written.join("")).toBe(`${RESTORE}history`);
  });

  it("reports no end for output outside a replay", async () => {
    const term = new Terminal({ cols: 20, rows: 10 });
    const onEnd = vi.fn();
    const writer = createReplaySizedWriter(term, () => null, onEnd);
    await new Promise<void>((resolve) => writer.write(`plain${END}`, resolve));
    expect(onEnd).not.toHaveBeenCalled();
  });

  it("stays at the replayed size on the end marker while the view has no size yet", async () => {
    const term = new Terminal({ cols: 20, rows: 10 });
    await replay(term, [RESTORE + SIZE_40x10 + END], () => null);
    expect([term.cols, term.rows]).toEqual([40, 10]);
  });

  it("does not resize for marker bytes a program prints", async () => {
    const term = new Terminal({ cols: 20, rows: 10 });
    await replay(term, [SIZE_40x10], () => null);
    expect([term.cols, term.rows]).toEqual([20, 10]);
  });

  it("keeps writing when the view is resized while a replay waits at a size marker", async () => {
    const term = new Terminal({ cols: 20, rows: 10 });
    const { writer, written } = recordedWriter(term, () => ({
      cols: 25,
      rows: 12,
    }));
    const done: number[] = [];
    writer.write(`${RESTORE}a${SIZE_40x10}`, () => done.push(1));
    term.resize(30, 10);
    writer.write(`b${END}`, () => done.push(2));
    writer.write("c", () => done.push(3));
    await until(() => done.length >= 3);
    expect(done).toEqual([1, 2, 3]);
    expect(lines(term)).toEqual(["abc"]);
    expect([term.cols, term.rows]).toEqual([25, 12]);
    expect(written).not.toContain("");
  });

  it("keeps writing when the view is resized while a chunk holding no output waits", async () => {
    const term = new Terminal({ cols: 20, rows: 10 });
    const { writer, written } = recordedWriter(term, () => null);
    const done: number[] = [];
    writer.write(`${RESTORE}a\x1b]7790;si`, () => done.push(1));
    writer.write("ze;40;1", () => done.push(2));
    writer.write("", () => done.push(3));
    term.resize(30, 10);
    writer.write("0\x07b", () => done.push(4));
    await until(() => done.length >= 4);
    expect(done).toEqual([1, 2, 3, 4]);
    expect(lines(term)).toEqual(["ab"]);
    expect([term.cols, term.rows]).toEqual([40, 10]);
    expect(written).not.toContain("");
  });

  it("runs each chunk's done once, even when a resize makes xterm call back written chunks again", async () => {
    const term = new Terminal({ cols: 20, rows: 10 });
    const writer = createReplaySizedWriter(term, () => null);
    const done: number[] = [];
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 100));
    writer.write("x", () => done.push(1));
    writer.write("y", () => done.push(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    term.resize(30, 10);
    vi.restoreAllMocks();
    await until(() => done.length >= 2);
    expect(done).toEqual([1, 2]);
  });

  /** Output redrawn at `n` sizes in turn, rebuilt as "keep" and "done" once each. */
  const resizedHistory = (n: number): string =>
    Array.from(
      { length: n },
      (_, i) => `\x1b]7790;size;${40 + (i % 2)};10\x07${REDRAWN_STATUS}`,
    ).join("");
  const rebuilt = (n: number): string[] =>
    Array.from({ length: n }, () => ["keep", "done"]).flat();

  /** How many times the event loop gets a turn at timers during `work`. */
  const turnsDuring = async (work: () => Promise<void>): Promise<number> => {
    let turns = 0;
    const turn = setInterval(() => turns++, 0);
    await work();
    clearInterval(turn);
    return turns;
  };

  it("rebuilds a history of many sizes without waiting on a timer at each", async () => {
    const term = new Terminal({ cols: 20, rows: 10 });
    const turns = await turnsDuring(() =>
      replay(term, [RESTORE + resizedHistory(50) + END], () => null),
    );
    expect(turns).toBeLessThan(5);
    expect(lines(term)).toEqual(rebuilt(50));
  });

  it("gives the rest of the app a turn while a history takes long", async () => {
    const term = new Terminal({ cols: 20, rows: 10 });
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 200));
    const turns = await turnsDuring(() =>
      replay(term, [RESTORE + resizedHistory(20) + END], () => null),
    );
    expect(turns).toBeGreaterThan(4);
    expect(lines(term)).toEqual(rebuilt(20));
  });

  it("gives the rest of the app a turn amid repaints at one size, too", async () => {
    const term = new Terminal({ cols: 40, rows: 4 });
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 5));
    const repaint = (i: number): string =>
      `\x1b[H${"\x1b[2K\x1b[1B".repeat(4)}\x1b[Hrow ${i}\r\n\x1b[A`;
    const history = Array.from({ length: 100 }, (_, i) => repaint(i)).join("");
    const turns = await turnsDuring(() =>
      replay(term, [RESTORE, `${SIZE_40x10}${history}${END}`], () => null),
    );
    expect(turns).toBeGreaterThan(4);
    expect(lines(term)).toContain("row 99");
  });

  it("writes nothing twice when a replay goes on while xterm is midway through its writes", async () => {
    const term = new Terminal({ cols: 40, rows: 10 });
    const writer = createReplaySizedWriter(term, () => null);
    await new Promise<void>((resolve) => writer.write(RESTORE, resolve));
    await new Promise((resolve) => setTimeout(resolve, 0));
    let now = 0;
    const clock = vi
      .spyOn(performance, "now")
      .mockImplementation(() => (now += 20));
    writer.write("x\r\n", () => undefined);
    writer.write("y\r\n", () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
    clock.mockImplementation(() => now);
    await new Promise<void>((resolve) =>
      writer.write(`${SIZE_40x10}z${END}`, resolve),
    );
    expect(lines(term)).toEqual(["x", "y", "z"]);
  });

  it("keeps writing after a chunk's done throws, and reports the failure outside xterm", async () => {
    const errors = catchReportedErrors();
    const term = new Terminal({ cols: 20, rows: 10 });
    const writer = createReplaySizedWriter(term, () => null);
    const done: number[] = [];
    writer.write("a", () => {
      throw new Error("done failed");
    });
    writer.write("", () => done.push(2));
    writer.write("b", () => done.push(3));
    writer.write("c", () => done.push(4));
    await until(() => done.length >= 3);
    expect(done).toEqual([2, 3, 4]);
    expect(lines(term)).toEqual(["abc"]);
    expect(errors).toEqual([new Error("done failed")]);
  });

  it("keeps writing after the done of a chunk ending at a marker throws, or the resize does", async () => {
    const errors = catchReportedErrors();
    const term = new Terminal({ cols: 20, rows: 10 });
    const { writer } = recordedWriter(
      Object.assign(term, {
        resize: () => {
          throw new Error("resize failed");
        },
      }),
      () => null,
    );
    const done: number[] = [];
    writer.write(`${RESTORE}a${SIZE_40x10}`, () => {
      throw new Error("done failed");
    });
    writer.write("b", () => done.push(2));
    await until(() => done.length >= 1);
    expect(done).toEqual([2]);
    expect(lines(term)).toEqual(["ab"]);
    expect(errors).toEqual([
      new Error("resize failed"),
      new Error("done failed"),
    ]);
  });

  it("runs done once when it writes again from inside itself", async () => {
    const { term, callBack } = manualTerm();
    const writer = createReplaySizedWriter(term, () => null);
    const done: string[] = [];
    writer.write("a", () => {
      done.push("a");
      writer.write("", () => done.push("empty"));
    });
    callBack();
    await Promise.resolve();
    await Promise.resolve();
    expect(done).toEqual(["a", "empty"]);
  });

  it("does not hold back later output behind a chunk holding no output", async () => {
    const { term, written, callBack } = manualTerm();
    const writer = createReplaySizedWriter(term, () => null);
    const done: number[] = [];
    writer.write("a", () => done.push(1));
    writer.write("", () => done.push(2));
    writer.write("b", () => done.push(3));
    expect(written).toEqual(["a", "b"]);
    callBack();
    callBack();
    await Promise.resolve();
    expect(done).toEqual([1, 2, 3]);
  });

  it("writes output without markers straight through, in order", () => {
    const written: string[] = [];
    const term = {
      write: (d: string, cb?: () => void) => {
        written.push(d);
        cb?.();
      },
      resize: () => undefined,
    } as unknown as Terminal;
    const writer = createReplaySizedWriter(term, () => null);
    let done = 0;
    writer.write("one", () => done++);
    writer.write("two", () => done++);
    expect(written).toEqual(["one", "two"]);
    expect(done).toBe(2);
  });

  it("leaves the terminal alone once disposed, even with a resize pending", async () => {
    const calls: string[] = [];
    const term = {
      write: (d: string, cb?: () => void) => {
        calls.push(`write:${d}`);
        cb?.();
      },
      resize: (cols: number, rows: number) => {
        calls.push(`resize:${cols}x${rows}`);
      },
    } as unknown as Terminal;
    const writer = createReplaySizedWriter(term, () => null);
    writer.write(`${RESTORE}a${SIZE_40x10}b`, () => undefined);
    writer.dispose();
    writer.write("c", () => undefined);
    await Promise.resolve();
    expect(calls).toEqual([`write:${RESTORE}`, "write:a"]);
  });
});
