// @vitest-environment jsdom
import type { ClientMessage, LogEntry } from "@zashiki/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientLog,
  INPUT_LOG_INTERVAL_MS,
  INPUT_LOG_QUEUE_CAPACITY,
  LOG_QUEUE_CAPACITY,
  reportUncaughtErrors,
} from "./client-log.js";
import { encodeClientMessage } from "./protocol.js";

type Report = Extract<ClientMessage, { t: "log.report" }>;

function fakeControl(status = "open") {
  const listeners = new Set<(s: string) => void>();
  const sent: Report[] = [];
  return {
    sent,
    entries: () => sent.flatMap((m) => m.records.map((r) => r.entry)),
    getStatus: () => status,
    send(msg: ClientMessage) {
      encodeClientMessage(msg);
      if (status === "open") sent.push(msg as Report);
      return status === "open";
    },
    onStatus(fn: (s: string) => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    become(s: string) {
      status = s;
      for (const fn of listeners) fn(s);
    },
  };
}

const error = (message: string): LogEntry => ({ kind: "error", message });
const input = (over: object = {}) => ({
  at: "2026-01-01T00:00:00.000Z",
  event: "keydown",
  valueLength: 0,
  valueTail: "",
  selectionStart: 0,
  selectionEnd: 0,
  ...over,
});

describe("ClientLog", () => {
  let now = 0;
  beforeEach(() => {
    vi.useFakeTimers();
    now = 1000;
  });
  afterEach(() => vi.useRealTimers());
  const create = () => new ClientLog(() => now);

  it("sends a record at once", () => {
    const control = fakeControl();
    const log = create();
    log.connect(control);
    log.report(error("x"));
    expect(control.sent).toEqual([
      {
        t: "log.report",
        records: [{ agoMs: 0, entry: error("x") }],
        dropped: 0,
      },
    ]);
  });

  it("keeps records while the server cannot be reached, and sends them with how long ago they were", () => {
    const control = fakeControl("closed");
    const log = create();
    log.connect(control);
    log.report(error("x"));
    now += 5000;
    control.become("open");
    expect(control.sent[0]?.records).toEqual([
      { agoMs: 5000, entry: error("x") },
    ]);
    control.become("open");
    expect(control.sent).toHaveLength(1);
  });

  it("lets go of the oldest beyond its capacity, and says how many", () => {
    const control = fakeControl("closed");
    const log = create();
    log.connect(control);
    for (let i = 0; i < LOG_QUEUE_CAPACITY + 3; i++) log.report(error(`${i}`));
    control.become("open");
    expect(control.sent[0]?.dropped).toBe(3);
    expect(control.entries()[0]).toEqual(error("3"));
    log.report(error("later"));
    expect(control.sent.at(-1)?.dropped).toBe(0);
  });

  it("leaves out a record the server would refuse, so it does not hold up the others", () => {
    const control = fakeControl();
    const log = create();
    log.connect(control);
    log.report({ kind: "error", message: "x", title: "y" } as LogEntry);
    log.report(error("fine"));
    expect(control.entries()).toEqual([error("fine")]);
  });

  it("reports the same error once a minute, cut at 500 characters", () => {
    const control = fakeControl();
    const log = create();
    log.connect(control);
    log.error("e".repeat(600));
    log.error("e".repeat(600));
    log.error("other");
    expect(control.entries()).toEqual([error("e".repeat(500)), error("other")]);
    now += 60_000;
    log.error("other");
    expect(control.entries()).toHaveLength(3);
  });

  it("sends typed input a second at a time, in reports of a size the server takes", () => {
    const control = fakeControl();
    const log = create();
    log.connect(control);
    for (let i = 0; i < INPUT_LOG_QUEUE_CAPACITY; i++) log.input(input());
    expect(control.sent).toHaveLength(0);
    vi.advanceTimersByTime(INPUT_LOG_INTERVAL_MS);
    expect(control.sent.map((m) => m.records.length)).toEqual([
      500, 500, 500, 500,
    ]);
  });

  it("does not let typed input push out other records", () => {
    const control = fakeControl("closed");
    const log = create();
    log.connect(control);
    log.report(error("x"));
    for (let i = 0; i < INPUT_LOG_QUEUE_CAPACITY; i++) log.input(input());
    control.become("open");
    expect(control.entries()[0]).toEqual(error("x"));
  });

  it("sends half a character as a replacement, since the server cannot read it", () => {
    const control = fakeControl();
    const log = create();
    log.connect(control);
    log.input(input({ valueTail: "\udc00a", data: "😀", key: "\ud83d" }));
    vi.advanceTimersByTime(INPUT_LOG_INTERVAL_MS);
    expect(control.entries()[0]).toMatchObject({
      valueTail: "\ufffda",
      data: "😀",
      key: "\ufffd",
    });
  });
});

describe("reportUncaughtErrors", () => {
  const listen = () => {
    const target = new EventTarget();
    const error = vi.fn();
    reportUncaughtErrors(target as unknown as Window, { error });
    return { target, error };
  };

  it("reports an uncaught error with where it was, without the address it was loaded from", () => {
    const { target, error } = listen();
    target.dispatchEvent(
      new ErrorEvent("error", {
        error: new TypeError("boom"),
        message: "TypeError: boom",
        filename: "http://localhost/assets/index.js?token=secret",
        lineno: 3,
        colno: 7,
      }),
    );
    expect(error).toHaveBeenCalledWith("TypeError: boom (index.js:3:7)");
  });

  it("reports an unhandled rejection", () => {
    const { target, error } = listen();
    const ev = Object.assign(new Event("unhandledrejection"), {
      reason: new Error("lost"),
    });
    target.dispatchEvent(ev);
    expect(error).toHaveBeenCalledWith("unhandled rejection: Error: lost");
  });

  it("leaves out the harmless resize notice", () => {
    const { target, error } = listen();
    target.dispatchEvent(
      new ErrorEvent("error", {
        message:
          "ResizeObserver loop completed with undelivered notifications.",
      }),
    );
    expect(error).not.toHaveBeenCalled();
  });
});
