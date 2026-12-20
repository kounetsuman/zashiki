// @vitest-environment jsdom
import { logEntrySchema, type TerminalInputEntry } from "@zashiki/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TypingEchoLog } from "./typing-echo-log.js";

describe("TypingEchoLog", () => {
  let now = 0;
  let logged: TerminalInputEntry[];
  let log: TypingEchoLog;

  beforeEach(() => {
    vi.useFakeTimers();
    now = 10_000;
    logged = [];
    log = new TypingEchoLog(
      (entry) => logged.push(entry),
      () => now,
    );
  });
  afterEach(() => {
    log.dispose();
    vi.useRealTimers();
  });

  const elapse = (ms: number): void => {
    now += ms;
  };
  const pause = (): void => {
    now += 3000;
    vi.advanceTimersByTime(3000);
  };
  /** One key, its echo arriving `arrive` ms later and parsed `parse` ms after that. */
  const echoed = (arrive: number, parse: number): void => {
    log.typed("@1");
    elapse(arrive);
    log.received();
    elapse(parse);
    log.written();
  };

  it("logs one line per run of typing, ended by a pause", () => {
    echoed(20, 5);
    elapse(200);
    echoed(40, 10);
    elapse(200);
    echoed(100, 50);
    expect(logged).toEqual([]);
    pause();

    expect(logged).toEqual([
      expect.objectContaining({
        kind: "operation",
        op: "terminal.input",
        cockpitTerminalId: "@1",
        outcome: "ended",
        keys: 3,
        measured: 3,
        arriveP50Ms: 40,
        arriveP90Ms: 100,
        arriveMaxMs: 100,
        echoP50Ms: 50,
        echoP90Ms: 150,
        echoMaxMs: 150,
        totalMs: 3000 + 2 * 200 + 25 + 50 + 150,
      }),
    ]);
    expect(logEntrySchema.safeParse(logged[0]).success).toBe(true);
  });

  it("measures a key only once the echo of the one before is in", () => {
    log.typed("@1");
    elapse(10);
    log.typed("@1");
    elapse(10);
    log.received();
    log.written();
    pause();

    expect(logged[0]).toMatchObject({ keys: 2, measured: 1, echoMaxMs: 20 });
  });

  it("does not measure a key typed while output was streaming", () => {
    log.received();
    log.written();
    elapse(100);
    echoed(30, 5);
    elapse(400);
    echoed(30, 5);
    pause();

    expect(logged[0]).toMatchObject({ keys: 2, measured: 1 });
  });

  it("waits for the chunk that arrived after the key to be written, not one before it", () => {
    log.received();
    elapse(400);
    log.typed("@1");
    elapse(10);
    log.written();
    elapse(10);
    log.received();
    elapse(10);
    log.written();
    pause();

    expect(logged[0]).toMatchObject({
      measured: 1,
      arriveMaxMs: 20,
      echoMaxMs: 30,
    });
  });

  it("waits past the pause for an echo still on its way", () => {
    log.typed("@1");
    pause();
    expect(logged).toEqual([]);
    elapse(1000);
    log.received();
    log.written();

    expect(logged[0]).toMatchObject({ keys: 1, measured: 1, echoMaxMs: 4000 });
  });

  it("gives up on an echo half a minute after the pause", () => {
    log.typed("@1");
    pause();
    now += 30_000;
    vi.advanceTimersByTime(30_000);

    expect(logged[0]).toMatchObject({ keys: 1, measured: 0 });
  });

  it("logs a run with no echo without the times", () => {
    log.typed("@1");
    pause();
    now += 30_000;
    vi.advanceTimersByTime(30_000);

    expect(logged[0]).toMatchObject({ keys: 1, measured: 0 });
    expect(logged[0]).not.toHaveProperty("echoMaxMs");
    expect(logEntrySchema.safeParse(logged[0]).success).toBe(true);
  });

  it("ends the run when typing moves to another terminal", () => {
    echoed(10, 5);
    elapse(500);
    echoed(10, 5);
    log.typed("@2");
    expect(logged.map((e) => [e.cockpitTerminalId, e.keys])).toEqual([
      ["@1", 2],
    ]);
    log.received();
    log.written();
    pause();
    expect(logged.map((e) => [e.cockpitTerminalId, e.keys])).toEqual([
      ["@1", 2],
      ["@2", 1],
    ]);
  });

  it("ends the run on a switch, so the next terminal's output is not taken for the echo", () => {
    log.typed("@1");
    log.switched();
    log.received();
    log.written();

    expect(logged[0]).toMatchObject({ cockpitTerminalId: "@1", measured: 0 });
    pause();
    expect(logged).toHaveLength(1);
  });

  it("logs nothing without typing", () => {
    log.received();
    log.written();
    pause();
    expect(logged).toEqual([]);
  });
});
