// @vitest-environment jsdom
import type { Terminal } from "@xterm/xterm";
import { logEntrySchema, type TerminalOpenEntry } from "@zashiki/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  noteSwitch,
  type Opening,
  TerminalOpenLog,
  takeSwitchTime,
  watchBlocked,
} from "./terminal-open-log.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const opening = (over: Partial<Opening> = {}): Opening => ({
  opId: "op-1",
  cockpitTerminalId: "@1",
  cause: "switch",
  since: 1000,
  ...over,
});

function setup() {
  let time = 1000;
  const inputHandler = {
    parse: (ms: number) => {
      time += ms;
      return "parsed";
    },
  };
  const term = {
    buffer: { normal: { length: 42 } },
    _core: { _inputHandler: inputHandler },
  } as unknown as Terminal;
  const entries: TerminalOpenEntry[] = [];
  const log = new TerminalOpenLog(
    term,
    (entry) => entries.push(entry),
    () => time,
  );
  return {
    log,
    entries,
    inputHandler,
    pass: (ms: number) => {
      time += ms;
    },
  };
}

describe("TerminalOpenLog", () => {
  it("logs an opening once, with where its time went", () => {
    const { log, entries, inputHandler, pass } = setup();
    log.begin(opening());
    pass(20);
    log.received(100, true);
    log.received(50, false);
    expect(inputHandler.parse(30)).toBe("parsed");
    log.resize(() => pass(7));
    log.resize(() => pass(3));
    log.pullBack(() => pass(2));
    log.replayEnded();
    log.received(999, false);
    pass(40);
    log.settled();
    pass(15);
    log.end("shown");
    log.end("left");

    expect(entries).toEqual([
      {
        kind: "operation",
        op: "terminal.open",
        opId: "op-1",
        cockpitTerminalId: "@1",
        totalMs: 117,
        outcome: "shown",
        cause: "switch",
        keptLive: false,
        replayChars: 150,
        sizeChanges: 3,
        pullBacks: 1,
        rows: 42,
        firstByteMs: 20,
        parseMs: 30,
        resizeMs: 12,
        blockedMs: 0,
        settleMs: 40,
        drawMs: 15,
      },
    ]);
    expect(logEntrySchema.safeParse(entries[0]).success).toBe(true);
  });

  it("logs whole numbers, which the server asks for", () => {
    const { log, entries, pass } = setup();
    log.begin(opening({ since: 999.4 }));
    pass(0.3);
    log.received(1, true);
    log.end("shown");
    expect(logEntrySchema.safeParse(entries[0]).success).toBe(true);
  });

  it("logs the one before as left when another begins", () => {
    const { log, entries } = setup();
    log.begin(opening());
    log.begin(opening({ opId: "op-2" }));
    log.end("disconnected");
    expect(entries.map((e) => [e.opId, e.outcome])).toEqual([
      ["op-1", "left"],
      ["op-2", "disconnected"],
    ]);
  });

  it("marks one shown without a replay as kept live", () => {
    const { log, entries } = setup();
    log.begin(opening());
    log.end("shown");
    expect(entries[0]).toMatchObject({ keptLive: true, replayChars: 0 });
    expect(entries[0]).not.toHaveProperty("firstByteMs");
  });

  it("does not log an opening again to a view mounted after it was shown", () => {
    const { log, entries } = setup();
    const same = opening();
    log.begin(same);
    log.end("shown");
    const later = setup();
    later.log.begin(same);
    expect(later.log.isMeasuring()).toBe(false);
    expect(entries).toHaveLength(1);
  });

  it("logs nothing as the view goes away, and stops timing xterm's parser", () => {
    const { log, entries, inputHandler } = setup();
    const { parse } = inputHandler;
    log.begin(opening());
    log.dispose();
    expect(entries).toEqual([]);
    expect(inputHandler.parse).not.toBe(parse);
  });

  it("measures the rest with an xterm whose parser is not found", () => {
    const entries: TerminalOpenEntry[] = [];
    const log = new TerminalOpenLog(
      { buffer: { normal: { length: 1 } } } as unknown as Terminal,
      (entry) => entries.push(entry),
      () => 1000,
    );
    log.begin(opening());
    log.end("shown");
    expect(entries[0]?.parseMs).toBe(0);
  });
});

describe("watchBlocked", () => {
  it("adds up only how late its timer is", () => {
    let time = 0;
    const watched = watchBlocked(() => time);
    time = 12;
    vi.advanceTimersByTime(10);
    expect(watched.blockedMs()).toBe(0);
    time = 122;
    vi.advanceTimersByTime(10);
    expect(watched.blockedMs()).toBe(100);
    watched.stop();
    time = 999;
    vi.advanceTimersByTime(100);
    expect(watched.blockedMs()).toBe(100);
  });
});

describe("takeSwitchTime", () => {
  it("is now when the switch was measured as an opening already", () => {
    noteSwitch("@1");
    setup().log.begin(opening());
    vi.advanceTimersByTime(4000);
    expect(takeSwitchTime("@1")).toBe(performance.now());
  });

  it("is when the switch was noted, once", () => {
    vi.setSystemTime(0);
    noteSwitch("@1");
    const noted = performance.now();
    vi.advanceTimersByTime(30);
    expect(takeSwitchTime("@1")).toBe(noted);
    expect(takeSwitchTime("@1")).toBe(performance.now());
  });

  it("is now for another terminal, or long after", () => {
    noteSwitch("@1");
    vi.advanceTimersByTime(30);
    expect(takeSwitchTime("@2")).toBe(performance.now());
    vi.advanceTimersByTime(6000);
    expect(takeSwitchTime("@1")).toBe(performance.now());
  });
});
