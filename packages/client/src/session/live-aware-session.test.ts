import { describe, expect, it, vi } from "vitest";
import type { AppSession } from "../App.js";
import { LiveAwareSession } from "./live-aware-session.js";

function setup(live: Set<string>) {
  const listeners = new Set<() => void>();
  const pool = {
    isLive: (id: string) => live.has(id),
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const inner = { select: vi.fn() } as unknown as AppSession & {
    select: ReturnType<typeof vi.fn>;
  };
  const session = new LiveAwareSession(inner, pool);
  const poolChanged = () => {
    for (const fn of listeners) fn();
  };
  return { session, inner, poolChanged };
}

describe("LiveAwareSession", () => {
  it("selects a terminal not kept live on the main terminal", () => {
    const { session, inner } = setup(new Set());
    session.select("a");
    expect(inner.select).toHaveBeenCalledWith("a");
    expect(session.getHeld()).toBe("a");
  });

  it("sends no select for a terminal kept live, so nothing is replayed", () => {
    const { session, inner } = setup(new Set(["b"]));
    session.select("a");
    session.select("b");
    expect(inner.select).toHaveBeenCalledTimes(1);
    expect(session.getHeld()).toBe("a");
  });

  it("keeps a terminal the main terminal already holds selected on it", () => {
    const live = new Set<string>();
    const { session, inner } = setup(live);
    session.select("a");
    live.add("a");
    session.select("a");
    expect(inner.select).toHaveBeenCalledTimes(2);
    expect(session.getHeld()).toBe("a");
  });

  it("takes the selected terminal over once it is no longer kept live", () => {
    const live = new Set(["b"]);
    const { session, inner, poolChanged } = setup(live);
    session.select("a");
    session.select("b");
    const held = vi.fn();
    session.subscribeHeld(held);
    live.delete("b");
    poolChanged();
    expect(inner.select).toHaveBeenLastCalledWith("b");
    expect(session.getHeld()).toBe("b");
    expect(held).toHaveBeenCalledTimes(1);
  });

  it("moves off a terminal once it is closed, onto the selected one", () => {
    const { session, inner } = setup(new Set(["b"]));
    session.select("a");
    session.select("b");
    session.setCockpitTerminals(new Set(["b"]));
    expect(inner.select).toHaveBeenLastCalledWith("b");
    expect(session.getHeld()).toBe("b");
  });

  it("takes over no terminal that is closed", () => {
    const live = new Set(["b"]);
    const { session, inner, poolChanged } = setup(live);
    session.select("a");
    session.select("b");
    session.setCockpitTerminals(new Set(["a"]));
    live.delete("b");
    poolChanged();
    expect(inner.select).toHaveBeenCalledTimes(1);
    expect(session.getHeld()).toBe("a");
  });
});
