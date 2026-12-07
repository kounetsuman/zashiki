import { describe, expect, it, vi } from "vitest";
import { XTERM_BYTES_PER_CELL } from "../lib/live-terminals.js";
import {
  LiveTerminalPool,
  type LiveTerminalSession,
} from "./live-terminal-pool.js";
import type { TermAttachStatus } from "./terminal-session.js";

function fakeSession(): LiveTerminalSession & {
  selected: string | null;
  setStatus(s: TermAttachStatus): void;
} {
  const statusListeners = new Set<(s: TermAttachStatus) => void>();
  return {
    selected: null,
    setStatus(s) {
      for (const fn of statusListeners) fn(s);
    },
    onStatus(fn) {
      statusListeners.add(fn);
      return () => statusListeners.delete(fn);
    },
    select(id) {
      this.selected = id;
    },
    dispose: vi.fn(),
    start: vi.fn(),
    input: vi.fn(),
    resize: vi.fn(),
    notifyWritten: vi.fn(),
    onData: () => () => undefined,
    getTermId: () => null,
    reconnect: vi.fn(),
    retryLostTerm: vi.fn(),
  };
}

function setup() {
  let time = 0;
  const sessions: ReturnType<typeof fakeSession>[] = [];
  const pool = new LiveTerminalPool({
    createSession: () => {
      const s = fakeSession();
      sessions.push(s);
      return s;
    },
    now: () => ++time,
  });
  const ids = () => pool.getSnapshot().map((t) => t.cockpitTerminalId);
  return { pool, sessions, ids };
}

const MB = 1024 ** 2;
const cellsOf = (mb: number) => (mb * MB) / XTERM_BYTES_PER_CELL;

describe("LiveTerminalPool", () => {
  it("attaches a terminal of its own for one shown, live once its history is written", () => {
    const { pool, sessions, ids } = setup();
    pool.show("a");
    expect(ids()).toEqual(["a"]);
    expect(sessions[0]?.selected).toBe("a");
    expect(pool.isLive("a")).toBe(false);
    pool.markLive("a");
    expect(pool.isLive("a")).toBe(true);
  });

  it("keeps one terminal per Cockpit Terminal shown again", () => {
    const { pool, sessions } = setup();
    pool.show("a");
    pool.show("b");
    pool.show("a");
    expect(sessions).toHaveLength(2);
  });

  it("over the budget, lets the least recently shown go and closes its session", () => {
    const { pool, sessions, ids } = setup();
    pool.setBudget(250 * MB);
    pool.show("a");
    pool.show("b");
    pool.show("c");
    pool.show("a");
    pool.setCells("b", cellsOf(100));
    pool.setCells("c", cellsOf(100));
    pool.setCells("a", cellsOf(100));
    expect(ids()).toEqual(["a", "c"]);
    expect(sessions[1]?.dispose).toHaveBeenCalled();
    expect(pool.isLive("b")).toBe(false);
  });

  it("keeps the shown one even alone over the budget", () => {
    const { pool, ids } = setup();
    pool.setBudget(10 * MB);
    pool.show("a");
    pool.setCells("a", cellsOf(100));
    expect(ids()).toEqual(["a"]);
  });

  it("lets go of terminals no longer to be kept", () => {
    const { pool, sessions, ids } = setup();
    pool.show("a");
    pool.show("b");
    pool.keepOnly(new Set(["b"]));
    expect(ids()).toEqual(["b"]);
    expect(sessions[0]?.dispose).toHaveBeenCalled();
  });

  it("re-attaches the kept terminal a term.reconnect is about", () => {
    const { pool, sessions } = setup();
    pool.show("a");
    const session = sessions[0];
    if (!session) throw new Error("no session");
    session.getTermId = () => "t-a";
    pool.handleMessage({ t: "term.reconnect", termIds: ["t-a"] });
    expect(session.reconnect).toHaveBeenCalled();
  });

  it("tells its listeners when the kept terminals change", () => {
    const { pool } = setup();
    const listener = vi.fn();
    pool.subscribe(listener);
    pool.show("a");
    pool.markLive("a");
    pool.show("a");
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("is no longer live once its connection drops, until its history is written again", () => {
    const { pool, sessions } = setup();
    pool.show("a");
    pool.markLive("a");
    sessions[0]?.setStatus("reconnecting");
    expect(pool.isLive("a")).toBe(false);
    pool.markLive("a");
    expect(pool.isLive("a")).toBe(true);
  });

  it("keeps no terminal again once let go for a crashed view, until it is closed", () => {
    const { pool, sessions, ids } = setup();
    pool.show("a");
    pool.forget("a");
    pool.show("a");
    expect(ids()).toEqual([]);
    expect(sessions).toHaveLength(1);
    pool.keepOnly(new Set());
    pool.show("a");
    expect(sessions).toHaveLength(2);
  });

  it("stays live while it reloads its full history", () => {
    const { pool, sessions } = setup();
    pool.show("a");
    pool.markLive("a");
    pool.reloadHistory("a");
    expect(sessions[0]?.reconnect).toHaveBeenCalled();
    sessions[0]?.setStatus("opening");
    expect(pool.isLive("a")).toBe(true);
    pool.markLive("a");
    sessions[0]?.setStatus("reconnecting");
    expect(pool.isLive("a")).toBe(false);
  });

  it("is no longer live once a reload fails to attach", () => {
    const { pool, sessions } = setup();
    pool.show("a");
    pool.markLive("a");
    pool.reloadHistory("a");
    sessions[0]?.setStatus("opening");
    sessions[0]?.setStatus("reconnecting");
    expect(pool.isLive("a")).toBe(false);
  });
});
