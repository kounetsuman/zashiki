// @vitest-environment jsdom
import {
  type CockpitTerminalState,
  logEntrySchema,
  type StartupStep,
  type TerminalStartEntry,
} from "@zashiki/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalStartLog } from "./terminal-start-log.js";

type Seen = {
  cockpitTerminalId: string;
  state: CockpitTerminalState;
  startupStep?: StartupStep;
};

const old: Seen = { cockpitTerminalId: "@old", state: "idle" };
const fresh = (
  startupStep?: StartupStep,
  state: CockpitTerminalState = "starting",
): Seen => ({
  cockpitTerminalId: "@new",
  state,
  ...(startupStep ? { startupStep } : {}),
});

describe("TerminalStartLog", () => {
  let now = 0;
  let logged: TerminalStartEntry[];
  let log: TerminalStartLog;

  beforeEach(() => {
    vi.useFakeTimers();
    now = 1000;
    logged = [];
    log = new TerminalStartLog(
      (entry) => logged.push(entry),
      () => now,
    );
  });
  afterEach(() => {
    log.dispose();
    vi.useRealTimers();
  });

  const at = (ms: number, terminals: Seen[]): void => {
    now = 1000 + ms;
    log.seen(terminals);
  };

  it("logs one line when the startup card goes away, with when each step was first seen", () => {
    log.begin("new", [old]);
    at(40, [old, fresh("shell")]);
    at(300, [old, fresh("shell")]);
    at(600, [old, fresh("claude")]);
    at(1200, [old, fresh("connect")]);
    at(1700, [old, fresh(undefined, "waiting_input")]);
    at(2000, [old, fresh(undefined, "waiting_input")]);

    expect(logged).toEqual([
      expect.objectContaining({
        kind: "operation",
        op: "terminal.start",
        cockpitTerminalId: "@new",
        cause: "new",
        outcome: "ready",
        totalMs: 1700,
        listedMs: 40,
        shellMs: 40,
        claudeMs: 600,
        connectMs: 1200,
        readyMs: 1700,
      }),
    ]);
    expect(logEntrySchema.safeParse(logged[0]).success).toBe(true);
  });

  it("leaves out a step it never saw", () => {
    log.begin("duplicate", [old]);
    at(900, [old, fresh("connect")]);
    at(1000, [old, fresh(undefined, "idle")]);

    expect(logged[0]).toMatchObject({ cause: "duplicate", connectMs: 900 });
    expect(logged[0]).not.toHaveProperty("shellMs");
    expect(logged[0]).not.toHaveProperty("claudeMs");
  });

  it.each([
    ["no_claude", "failed"],
    ["exited", "failed"],
  ] as const)("a start ending in %s is %s", (state, outcome) => {
    log.begin("new", [old]);
    at(100, [old, fresh("shell")]);
    at(5000, [old, fresh(undefined, state)]);

    expect(logged[0]).toMatchObject({ outcome, totalMs: 5000 });
    expect(logged[0]).not.toHaveProperty("readyMs");
  });

  it("a terminal closed before it was ready is closed", () => {
    log.begin("new", [old]);
    at(100, [old, fresh("shell")]);
    at(400, [old]);

    expect(logged[0]).toMatchObject({ outcome: "closed", totalMs: 400 });
  });

  it("gives up after two minutes, with or without a row", () => {
    log.begin("new", [old]);
    now += 120_000;
    vi.advanceTimersByTime(120_000);

    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ outcome: "timeout" });
    expect(logged[0]).not.toHaveProperty("cockpitTerminalId");
    expect(logged[0]).not.toHaveProperty("listedMs");
  });

  it("gives two quick starts the new rows in the order they were asked for", () => {
    log.begin("new", [old]);
    now = 1010;
    log.begin("new", [old]);
    at(50, [
      old,
      { cockpitTerminalId: "@a", state: "starting", startupStep: "shell" },
    ]);
    at(80, [
      old,
      { cockpitTerminalId: "@a", state: "starting", startupStep: "shell" },
      { cockpitTerminalId: "@b", state: "starting", startupStep: "shell" },
    ]);
    at(500, [
      old,
      { cockpitTerminalId: "@a", state: "idle" },
      { cockpitTerminalId: "@b", state: "idle" },
    ]);

    expect(logged.map((e) => [e.cockpitTerminalId, e.listedMs])).toEqual([
      ["@a", 50],
      ["@b", 70],
    ]);
  });

  it("does not give a second start the terminal of a first one that already ended", () => {
    log.begin("new", [old]);
    now = 1010;
    log.begin("new", [old]);
    const a = { cockpitTerminalId: "@a", state: "idle" as const };
    at(50, [old, { ...a, state: "starting", startupStep: "shell" }]);
    at(300, [old, a]);
    at(400, [old, a]);
    at(500, [old, a, { cockpitTerminalId: "@b", state: "idle" }]);

    expect(logged.map((e) => [e.cockpitTerminalId, e.listedMs])).toEqual([
      ["@a", 50],
      ["@b", 490],
    ]);
  });

  it("does not take a terminal that was there before it was asked for", () => {
    log.begin("new", [old, fresh("shell")]);
    at(100, [old, fresh(undefined, "idle")]);

    expect(logged).toEqual([]);
  });
});
