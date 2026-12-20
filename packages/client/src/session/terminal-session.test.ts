import type { ClientMessage } from "@zashiki/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OUTPUT_STALL_MS } from "../lib/output-stall.js";
import { RESTORE_START } from "../lib/terminal-replay.js";
import type { ControlLike, ControlStatus } from "../ws/control.js";
import type {
  TermSelectMessage,
  TermSocketHandle,
  TermSocketHandlers,
} from "../ws/term.js";
import {
  type HistoryNotReceived,
  TerminalSession,
} from "./terminal-session.js";

class FakeControl implements ControlLike {
  status: ControlStatus = "open";
  sendResult = true;
  readonly sent: ClientMessage[] = [];
  private readonly statusListeners = new Set<(s: ControlStatus) => void>();

  getStatus(): ControlStatus {
    return this.status;
  }

  send(msg: ClientMessage): boolean {
    if (!this.sendResult) return false;
    this.sent.push(msg);
    return true;
  }

  onStatus(fn: (s: ControlStatus) => void): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  setStatus(s: ControlStatus): void {
    this.status = s;
    for (const fn of this.statusListeners) fn(s);
  }
}

interface FakeTermSocket {
  termId: string;
  handlers: TermSocketHandlers;
  handle: TermSocketHandle & {
    sent: string[];
    /** Keys and selects in the order they were sent. */
    frames: (string | TermSelectMessage)[];
    closed: boolean;
  };
}

function setup(
  opts: {
    ackThresholdChars?: number;
    generateOpId?(): string;
    onHistoryNotReceived?(report: HistoryNotReceived): void;
  } = {},
) {
  const control = new FakeControl();
  const sockets: FakeTermSocket[] = [];
  let seq = 0;
  const session = new TerminalSession({
    control,
    openTermSocket: (termId, handlers) => {
      const sent: string[] = [];
      const frames: (string | TermSelectMessage)[] = [];
      const handle = {
        sent,
        frames,
        closed: false,
        send: (data: string) => {
          sent.push(data);
          frames.push(data);
          return true;
        },
        select: (msg: TermSelectMessage) => {
          frames.push(msg);
          return true;
        },
        close(): void {
          handle.closed = true;
        },
      };
      sockets.push({ termId, handlers, handle });
      return handle;
    },
    generateTermId: () => `term-${++seq}`,
    ackThresholdChars: opts.ackThresholdChars ?? 100,
    ...(opts.generateOpId ? { generateOpId: opts.generateOpId } : {}),
    ...(opts.onHistoryNotReceived
      ? { onHistoryNotReceived: opts.onHistoryNotReceived }
      : {}),
  });
  return { control, sockets, session };
}

function sentOfType<T extends ClientMessage["t"]>(
  control: FakeControl,
  t: T,
): Extract<ClientMessage, { t: T }>[] {
  return control.sent.filter((m) => m.t === t) as Extract<
    ClientMessage,
    { t: T }
  >[];
}

describe("TerminalSession view size", () => {
  it("keeps the last usable size the view measured, also while suspended", () => {
    const { session } = setup();
    expect(session.getViewSize()).toBeNull();
    session.start(1, 1);
    expect(session.getViewSize()).toBeNull();
    session.resize(200, 50);
    session.suspend();
    session.resize(2, 1);
    expect(session.getTermId()).toBeNull();
    expect(session.getViewSize()).toEqual({ cols: 200, rows: 50 });
  });
});

describe("TerminalSession openings", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function watched() {
    let seq = 0;
    const t = setup({ generateOpId: () => `op-${++seq}` });
    const told: string[] = [];
    const listener = {
      begun: (o: { opId: string; cause: string }) =>
        told.push(`${o.opId} ${o.cause}`),
      ended: (outcome: string) => told.push(outcome),
    };
    t.session.onOpening(listener);
    return { ...t, told, listener };
  }

  it("sends the id of the opening with the terminal opened and each one switched to", () => {
    const { control, sockets, session, told } = watched();
    session.select("@1");
    session.start(80, 24);
    expect(sentOfType(control, "term.open")[0]?.opId).toBe("op-1");
    sockets[0]?.handlers.onOpen?.();
    session.select("@2");
    session.select("@2");
    const selects = sockets[0]?.handle.frames.filter(
      (f) => typeof f !== "string",
    );
    expect(selects?.map((m) => [m.cockpitTerminalId, m.opId])).toEqual([
      ["@1", "op-1"],
      ["@2", "op-2"],
      ["@2", undefined],
    ]);
    expect(told).toEqual(["op-1 first", "op-2 switch"]);
  });

  it("tells a lost connection, and the reconnect after it", () => {
    const { control, sockets, session, told } = watched();
    session.select("@1");
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    sockets[0]?.handlers.onClose?.(1006);
    vi.advanceTimersByTime(60_000);
    expect(told).toEqual(["op-1 first", "disconnected", "op-2 reconnect"]);
    expect(sentOfType(control, "term.open").at(-1)?.opId).toBe("op-2");
  });

  it("stays one opening while the control connection is waited for", () => {
    const { control, session, told } = watched();
    control.status = "closed";
    session.select("@1");
    session.start(80, 24);
    control.setStatus("open");
    expect(told).toEqual(["op-1 first"]);
    expect(sentOfType(control, "term.open")[0]?.opId).toBe("op-1");
  });

  it("tells one begun already to a view that comes later", () => {
    const { session, told, listener } = watched();
    session.select("@1");
    session.onOpening(listener);
    expect(told).toEqual(["op-1 first", "op-1 first"]);
  });

  it("tells it was left as the session is suspended or disposed", () => {
    const { session, told } = watched();
    session.select("@1");
    session.start(80, 24);
    session.suspend();
    session.select("@2");
    session.resume();
    session.dispose();
    expect(told).toEqual(["op-1 first", "left", "op-2 reconnect", "left"]);
  });

  it("sends no id when none are made", () => {
    const { control, session } = setup();
    session.select("@1");
    session.start(80, 24);
    expect(sentOfType(control, "term.open")[0]).not.toHaveProperty("opId");
  });
});

describe("TerminalSession", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends term.open on start, and on socket open becomes attached with an initial ACK(0)", () => {
    const { control, sockets, session } = setup();
    session.start(120, 40);
    expect(control.sent).toEqual([
      { t: "term.open", termId: "term-1", cols: 120, rows: 40 },
    ]);
    expect(sockets).toHaveLength(1);
    expect(session.getStatus()).toBe("opening");

    sockets[0]?.handlers.onOpen?.();
    expect(session.getStatus()).toBe("attached");
    expect(sentOfType(control, "term.ack")).toEqual([
      { t: "term.ack", termId: "term-1", bytes: 0 },
    ]);
  });

  it("waits while control is disconnected and opens once it becomes open", () => {
    const { control, sockets, session } = setup();
    control.status = "closed";
    session.start(80, 24);
    expect(session.getStatus()).toBe("waiting-control");
    expect(sockets).toHaveLength(0);

    control.setStatus("open");
    expect(sockets).toHaveLength(1);
    expect(sentOfType(control, "term.open")).toHaveLength(1);
  });

  it("delivers pty data to onData subscribers and forwards input to the socket", () => {
    const { sockets, session } = setup();
    const received: string[] = [];
    session.onData((d) => received.push(d));
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();

    sockets[0]?.handlers.onData?.("hello");
    expect(received).toEqual(["hello"]);

    session.input("ls\r");
    expect(sockets[0]?.handle.sent).toEqual(["ls\r"]);
  });

  it("notifyWritten batches ACKs and sends them at the threshold", () => {
    const { control, sockets, session } = setup({ ackThresholdChars: 100 });
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    control.sent.length = 0;

    session.notifyWritten(60);
    expect(sentOfType(control, "term.ack")).toHaveLength(0);
    session.notifyWritten(50); // total 110 >= 100
    expect(sentOfType(control, "term.ack")).toEqual([
      { t: "term.ack", termId: "term-1", bytes: 110 },
    ]);
  });

  it("re-accumulates ACKs while control is down and flushes them when control recovers", () => {
    const { control, sockets, session } = setup({ ackThresholdChars: 100 });
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    control.sent.length = 0;

    control.sendResult = false; // control WS down
    session.notifyWritten(150);
    expect(sentOfType(control, "term.ack")).toHaveLength(0);

    control.sendResult = true;
    control.setStatus("open"); // reconnect complete
    expect(sentOfType(control, "term.ack")).toEqual([
      { t: "term.ack", termId: "term-1", bytes: 150 },
    ]);
  });

  it("sends a select on the term socket, in order with the keys typed around it", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();

    session.input("n");
    session.select("@2");
    session.input("y\r");
    expect(sockets[0]?.handle.frames).toEqual([
      "n",
      { t: "term.select", termId: "term-1", cockpitTerminalId: "@2" },
      "y\r",
    ]);
    expect(sentOfType(control, "term.select")).toHaveLength(0);
  });

  it("switches while control is down, and does not resend the selection when control reopens", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    control.sent.length = 0;

    control.sendResult = false;
    control.setStatus("closed");
    session.select("@2");
    expect(sockets[0]?.handle.frames).toEqual([
      { t: "term.select", termId: "term-1", cockpitTerminalId: "@2" },
    ]);

    control.sendResult = true;
    control.setStatus("open");
    expect(sentOfType(control, "term.select")).toHaveLength(0);
    expect(sockets[0]?.handle.frames).toHaveLength(1);
  });

  it("resends a resize that control could not send once control reopens", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    control.sent.length = 0;

    control.sendResult = false;
    control.setStatus("closed");
    session.resize(132, 50);

    control.sendResult = true;
    control.setStatus("open");
    expect(sentOfType(control, "term.resize")).toEqual([
      { t: "term.resize", termId: "term-1", cols: 132, rows: 50 },
    ]);
  });

  it("sends a select chosen before attach once the term socket opens, even while control is down", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    session.select("@3");

    control.sendResult = false;
    control.setStatus("closed");
    sockets[0]?.handlers.onOpen?.();
    expect(sockets[0]?.handle.frames).toEqual([
      { t: "term.select", termId: "term-1", cockpitTerminalId: "@3" },
    ]);
  });

  it("sends nothing extra when control reopens without having dropped", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    session.select("@2");
    control.sent.length = 0;

    control.setStatus("open");
    expect(control.sent).toEqual([]);
  });

  it("select remembers the window and carries it over to term.open on reconnect", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    session.select("@5");
    expect(sockets[0]?.handle.frames).toEqual([
      { t: "term.select", termId: "term-1", cockpitTerminalId: "@5" },
    ]);

    // Server-initiated disconnect -> reopen with a new termId after backoff
    sockets[0]?.handlers.onClose?.();
    expect(session.getStatus()).toBe("reconnecting");
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(2);
    expect(sockets[1]?.termId).toBe("term-2");
    const opens = sentOfType(control, "term.open");
    expect(opens[1]).toEqual({
      t: "term.open",
      termId: "term-2",
      cockpitTerminalId: "@5",
      cols: 80,
      rows: 24,
    });
  });

  it("resize remembers the dimensions, sends term.resize, and reflects them on reopen", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    // On attach it equals term.open (80x24), so resize isn't sent (avoids a wasteful send).
    session.resize(200, 50);
    expect(sentOfType(control, "term.resize")).toEqual([
      { t: "term.resize", termId: "term-1", cols: 200, rows: 50 },
    ]);

    sockets[0]?.handlers.onClose?.();
    vi.advanceTimersByTime(500);
    const opens = sentOfType(control, "term.open");
    expect(opens[1]?.cols).toBe(200);
    expect(opens[1]?.rows).toBe(50);
  });

  it("resends the current cols/rows via term.resize on attach completion (recovers a swallowed onRender re-fit)", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    // Simulates a resize from an onRender re-fit arriving during opening (before
    // attach) -> it's swallowed, but this.cols/rows are updated.
    session.resize(143, 40);
    expect(sentOfType(control, "term.resize")).toHaveLength(0);

    sockets[0]?.handlers.onOpen?.();
    expect(sentOfType(control, "term.resize")).toEqual([
      { t: "term.resize", termId: "term-1", cols: 143, rows: 40 },
    ]);
  });

  it("on a 4404 disconnect (server still processing term.open), reopens only the WS with the same termId", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);

    // The handshake succeeds before termId verification -> closed with 4404 right after open
    sockets[0]?.handlers.onOpen?.();
    sockets[0]?.handlers.onClose?.(4404);
    expect(session.getStatus()).toBe("reconnecting");
    vi.advanceTimersByTime(500);

    // term.open is not re-sent (a double open of the same termId causes term_exists)
    expect(sentOfType(control, "term.open")).toHaveLength(1);
    expect(sockets).toHaveLength(2);
    expect(sockets[1]?.termId).toBe("term-1");

    sockets[1]?.handlers.onOpen?.();
    expect(session.getStatus()).toBe("attached");
  });

  it("keeps growing the attempt while 4404 persists, and only resets it once data is received", () => {
    const { sockets, session } = setup();
    session.start(80, 24);

    sockets[0]?.handlers.onOpen?.();
    sockets[0]?.handlers.onClose?.(4404);
    vi.advanceTimersByTime(500); // attempt 0 -> 500ms
    sockets[1]?.handlers.onOpen?.();
    sockets[1]?.handlers.onClose?.(4404);
    vi.advanceTimersByTime(999); // attempt 1 -> 1000ms (open does not reset it)
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(3);

    sockets[2]?.handlers.onOpen?.();
    sockets[2]?.handlers.onData?.("output"); // real data resets attempt
    sockets[2]?.handlers.onClose?.(4404);
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(4);
  });

  it("gives up re-attaching after persistent 4404 and restarts from term.open with a new termId", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);

    // If term.open failed on the server side (e.g. work_not_found),
    // re-attaching the same termId stays 4404 forever -> switch to a full reopen at the limit
    for (let i = 0; i < 5; i++) {
      sockets[i]?.handlers.onOpen?.();
      sockets[i]?.handlers.onClose?.(4404);
      vi.advanceTimersByTime(10_000);
    }
    expect(sockets).toHaveLength(6);
    expect(sockets[5]?.termId).toBe("term-2");
    expect(sentOfType(control, "term.open")).toHaveLength(2);
  });

  it("a window selected before attach is sent via term.select on attach completion", () => {
    const { sockets, session } = setup();
    session.start(80, 24);
    session.select("@7"); // still opening (before socket open)
    expect(sockets[0]?.handle.frames).toHaveLength(0);

    sockets[0]?.handlers.onOpen?.();
    expect(sockets[0]?.handle.frames).toEqual([
      { t: "term.select", termId: "term-1", cockpitTerminalId: "@7" },
    ]);
  });

  it("on a non-4404 disconnect, emits the visible-screen clear sequence to onData", () => {
    const { sockets, session } = setup();
    const received: string[] = [];
    session.onData((d) => received.push(d));
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    received.length = 0; // reset data from around attach

    sockets[0]?.handlers.onClose?.(1011); // non-4404 disconnect
    expect(received).toEqual(["\x1b[H\x1b[2J"]);
  });

  it("does not emit the clear sequence on a 4404 disconnect (the PTY is still alive)", () => {
    const { sockets, session } = setup();
    const received: string[] = [];
    session.onData((d) => received.push(d));
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    received.length = 0;

    sockets[0]?.handlers.onClose?.(4404);
    expect(received).toHaveLength(0);
  });

  it("dispose sends term.close, closes the socket, and never reconnects afterward", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    session.dispose();
    expect(sentOfType(control, "term.close")).toEqual([
      { t: "term.close", termId: "term-1" },
    ]);
    expect(sockets[0]?.handle.closed).toBe(true);
    expect(session.getStatus()).toBe("disposed");
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
  });
});

describe("TerminalSession history watch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function watched() {
    const told: HistoryNotReceived[] = [];
    const t = setup({ onHistoryNotReceived: (r) => told.push(r) });
    t.session.select("@1");
    t.session.start(80, 24);
    t.sockets[0]?.handlers.onOpen?.();
    return { ...t, told };
  }

  it("tells of a terminal attached whose history does not arrive", () => {
    const { sockets, told } = watched();
    sockets[0]?.handlers.onData?.("live output, no history");
    vi.advanceTimersByTime(OUTPUT_STALL_MS);
    expect(told).toEqual([
      { cockpitTerminalId: "@1", after: "attach", waitedMs: OUTPUT_STALL_MS },
    ]);
  });

  it("says nothing once the history starts, even cut across two chunks", () => {
    const { sockets, told } = watched();
    sockets[0]?.handlers.onData?.(`x${RESTORE_START.slice(0, 5)}`);
    sockets[0]?.handlers.onData?.(`${RESTORE_START.slice(5)}history`);
    vi.advanceTimersByTime(OUTPUT_STALL_MS * 2);
    expect(told).toEqual([]);
  });

  it("tells of a terminal switched to whose history does not arrive", () => {
    const { sockets, session, told } = watched();
    sockets[0]?.handlers.onData?.(`${RESTORE_START}history`);
    session.select("@2");
    vi.advanceTimersByTime(OUTPUT_STALL_MS);
    expect(told).toEqual([
      { cockpitTerminalId: "@2", after: "switch", waitedMs: OUTPUT_STALL_MS },
    ]);
  });

  it("waits from the moment the page is shown again", () => {
    const { session, told } = watched();
    vi.advanceTimersByTime(OUTPUT_STALL_MS - 500);
    session.pageShown();
    vi.advanceTimersByTime(OUTPUT_STALL_MS - 1);
    expect(told).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(told).toHaveLength(1);
  });

  it("stops waiting when the connection is lost, suspended or disposed", () => {
    for (const end of [
      (t: ReturnType<typeof watched>) => t.sockets[0]?.handlers.onClose?.(1006),
      (t: ReturnType<typeof watched>) => t.session.suspend(),
      (t: ReturnType<typeof watched>) => t.session.dispose(),
    ]) {
      const t = watched();
      end(t);
      vi.advanceTimersByTime(OUTPUT_STALL_MS * 2);
      expect(t.told).toEqual([]);
      t.session.dispose();
    }
  });
});

describe("TerminalSession.suspend / resume", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("suspend sends term.close, closes the socket, and never respawns afterward", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();

    session.suspend();
    expect(sentOfType(control, "term.close")).toEqual([
      { t: "term.close", termId: "term-1" },
    ]);
    expect(sockets[0]?.handle.closed).toBe(true);
    // A disconnect-driven reconnect must not run either
    sockets[0]?.handlers.onClose?.(1011);
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
  });

  it("suspending while awaiting reconnect discards the timer and does not reopen", () => {
    const { sockets, session } = setup();
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    sockets[0]?.handlers.onClose?.(1011); // work gone -> waiting for backoff
    expect(session.getStatus()).toBe("reconnecting");

    session.suspend();
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1); // does not respawn
  });

  it("resume reopens with a new termId and does not carry over a vanished displayed window", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    session.select("@5");
    session.suspend();
    control.sent.length = 0;

    session.resume();
    expect(sockets).toHaveLength(2);
    const opens = sentOfType(control, "term.open");
    expect(opens).toEqual([
      { t: "term.open", termId: "term-2", cols: 80, rows: 24 },
    ]);
  });

  it("resume without a prior suspend and a double suspend are no-ops", () => {
    const { sockets, session } = setup();
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();

    session.resume(); // not suspended -> no-op
    expect(sockets).toHaveLength(1);

    session.suspend();
    session.suspend(); // double -> no-op
    session.resume();
    session.resume(); // double resume -> opens only once
    expect(sockets).toHaveLength(2);
  });
});

describe("TerminalSession.reconnect (term.reconnect)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("closes the old socket and reopens with a new termId plus the currently displayed cockpitTerminalId", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    session.select("@5");
    control.sent.length = 0;

    session.reconnect();
    expect(sockets[0]?.handle.closed).toBe(true);
    expect(sockets).toHaveLength(2);
    const opens = sentOfType(control, "term.open");
    expect(opens).toEqual([
      {
        t: "term.open",
        termId: "term-2",
        cockpitTerminalId: "@5",
        cols: 80,
        rows: 24,
      },
    ]);
    expect(session.getStatus()).toBe("opening");

    sockets[1]?.handlers.onOpen?.();
    expect(session.getStatus()).toBe("attached");
  });

  it("is a no-op before start and after dispose", () => {
    const { sockets, session } = setup();
    session.reconnect();
    expect(sockets).toHaveLength(0);

    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    session.dispose();
    session.reconnect();
    expect(sockets).toHaveLength(1);
    expect(session.getStatus()).toBe("disposed");
  });

  it("reconnect while awaiting reconnect (retryTimer) discards the wait and reopens immediately", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    sockets[0]?.handlers.onClose?.(1011); // server-initiated disconnect -> waiting for backoff
    expect(session.getStatus()).toBe("reconnecting");

    session.reconnect();
    expect(sentOfType(control, "term.open")).toHaveLength(2);
    // A discarded timer firing must not open a second time
    vi.advanceTimersByTime(60_000);
    expect(sentOfType(control, "term.open")).toHaveLength(2);
  });
});

describe("TerminalSession.retryLostTerm (unknown_term)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("closes the old socket and reopens with a new termId only after the backoff", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    session.select("@5");

    session.retryLostTerm();
    expect(sockets[0]?.handle.closed).toBe(true);
    expect(session.getStatus()).toBe("reconnecting");
    expect(sentOfType(control, "term.open")).toHaveLength(1);

    vi.advanceTimersByTime(500);
    expect(sentOfType(control, "term.open")).toEqual([
      { t: "term.open", termId: "term-1", cols: 80, rows: 24 },
      {
        t: "term.open",
        termId: "term-2",
        cockpitTerminalId: "@5",
        cols: 80,
        rows: 24,
      },
    ]);
  });

  it("clears the lost term's screen while waiting", () => {
    const { sockets, session } = setup();
    const received: string[] = [];
    session.onData((d) => received.push(d));
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    sockets[0]?.handlers.onData?.("old screen");

    session.retryLostTerm();
    expect(received).toEqual(["old screen", "\x1b[H\x1b[2J"]);
  });

  it("waits longer each time the reopened term is lost again before any output", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    const waits: number[] = [];
    for (let round = 0; round < 3; round++) {
      sockets.at(-1)?.handlers.onOpen?.();
      session.retryLostTerm();
      const opensBefore = sentOfType(control, "term.open").length;
      let waited = 0;
      while (
        sentOfType(control, "term.open").length === opensBefore &&
        waited < 20_000
      ) {
        vi.advanceTimersByTime(100);
        waited += 100;
      }
      waits.push(waited);
    }
    expect(waits).toEqual([500, 1000, 2000]);
  });

  it("still reattaches the same termId on 4404 after several lost-term retries", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    for (let round = 0; round < 5; round++) {
      sockets.at(-1)?.handlers.onOpen?.();
      session.retryLostTerm();
      vi.advanceTimersByTime(10_000);
    }
    const opens = sentOfType(control, "term.open").length;
    const reopened = sockets.at(-1);

    // The WS upgrade can beat term.open on the server; that term.open still lands, so keep its termId.
    reopened?.handlers.onClose?.(4404);
    vi.advanceTimersByTime(10_000);
    expect(sockets.at(-1)?.termId).toBe(reopened?.termId);
    expect(sentOfType(control, "term.open")).toHaveLength(opens);
  });

  it("selecting another window during the wait reopens on it at once", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    session.select("@dead");
    for (let round = 0; round < 5; round++) {
      sockets.at(-1)?.handlers.onOpen?.();
      session.retryLostTerm();
      vi.advanceTimersByTime(10_000);
    }
    sockets.at(-1)?.handlers.onOpen?.();
    session.retryLostTerm();
    const opens = sentOfType(control, "term.open").length;

    session.select("@ok");
    expect(sentOfType(control, "term.open").slice(opens)).toEqual([
      expect.objectContaining({ cockpitTerminalId: "@ok" }),
    ]);
    vi.advanceTimersByTime(60_000);
    expect(sentOfType(control, "term.open")).toHaveLength(opens + 1);
  });

  it("selecting during a same-termId 4404 wait keeps that termId", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    sockets[0]?.handlers.onClose?.(4404);

    session.select("@7");
    expect(sentOfType(control, "term.open")).toHaveLength(1);
    vi.advanceTimersByTime(10_000);
    expect(sockets.at(-1)?.termId).toBe("term-1");
  });

  it("output from the reopened term resets the wait", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    session.retryLostTerm();
    vi.advanceTimersByTime(500);
    sockets[1]?.handlers.onOpen?.();
    sockets[1]?.handlers.onData?.("prompt");

    session.retryLostTerm();
    vi.advanceTimersByTime(500);
    expect(sentOfType(control, "term.open")).toHaveLength(3);
  });

  it("keeps the retry already scheduled by a disconnect instead of adding another", () => {
    const { control, sockets, session } = setup();
    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    sockets[0]?.handlers.onClose?.(1011);

    session.retryLostTerm();
    vi.advanceTimersByTime(60_000);
    expect(sentOfType(control, "term.open")).toHaveLength(2);
  });

  it("is a no-op before start, while suspended and after dispose", () => {
    const { sockets, session } = setup();
    session.retryLostTerm();
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(0);
    expect(session.getStatus()).toBe("idle");

    session.start(80, 24);
    sockets[0]?.handlers.onOpen?.();
    session.suspend();
    session.retryLostTerm();
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
    expect(session.getStatus()).toBe("idle");

    session.dispose();
    session.retryLostTerm();
    expect(session.getStatus()).toBe("disposed");
  });
});
