// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { SessionEvent } from "@zashiki/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SESSION_STATS_POLL_MS,
  useSessionStats,
  useSubagentSteps,
} from "./useSessionStats.js";

function prompt(text: string): SessionEvent {
  return { at: 1, kind: "prompt", text };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useSessionStats", () => {
  it("fetches the terminal's events at once and again every poll", async () => {
    const stats = vi.fn(async (id: string) => [prompt(id)]);
    const api = { stats };
    const { result } = renderHook(() => useSessionStats(api, "t1"));
    expect(result.current).toBeNull();
    await act(async () => {});
    expect(result.current).toEqual([prompt("t1")]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_STATS_POLL_MS);
    });
    expect(stats).toHaveBeenCalledTimes(2);
  });

  it("does not fetch while no terminal is given", async () => {
    const stats = vi.fn(async () => []);
    const api = { stats };
    const { result } = renderHook(() => useSessionStats(api, null));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_STATS_POLL_MS);
    });
    expect(stats).not.toHaveBeenCalled();
    expect(result.current).toBeNull();
  });

  it("drops the previous terminal's events when another is given", async () => {
    let resolve: (value: SessionEvent[]) => void = () => undefined;
    const stats = vi
      .fn<(id: string) => Promise<SessionEvent[]>>()
      .mockResolvedValueOnce([prompt("t1")])
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      );
    const api = { stats };
    const { result, rerender } = renderHook(
      ({ id }) => useSessionStats(api, id),
      { initialProps: { id: "t1" } },
    );
    await act(async () => {});
    expect(result.current).toEqual([prompt("t1")]);

    rerender({ id: "t2" });
    expect(result.current).toBeNull();
    await act(async () => resolve([prompt("t2")]));
    expect(result.current).toEqual([prompt("t2")]);
  });

  it("keeps the last events when a poll fails", async () => {
    const stats = vi
      .fn<(id: string) => Promise<SessionEvent[]>>()
      .mockResolvedValueOnce([prompt("kept")])
      .mockRejectedValueOnce(new Error("HTTP 503"));
    const api = { stats };
    const { result } = renderHook(() => useSessionStats(api, "t1"));
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_STATS_POLL_MS);
    });
    expect(stats).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual([prompt("kept")]);
  });

  it("keeps the same events when a poll answers with the same events", async () => {
    const stats = vi.fn(async () => [prompt("same")]);
    const api = { stats };
    const { result } = renderHook(() => useSessionStats(api, "t1"));
    await act(async () => {});
    const first = result.current;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_STATS_POLL_MS);
    });
    expect(stats).toHaveBeenCalledTimes(2);
    expect(result.current).toBe(first);
  });
});

describe("useSubagentSteps", () => {
  it("fetches the agent's steps at once and again every poll, as often as the terminal's", async () => {
    const load = vi.fn(async (agentId: string) => [prompt(agentId)]);
    const { result } = renderHook(() => useSubagentSteps(load, "a1"));
    expect(result.current).toEqual({ events: null, failed: false });
    await act(async () => {});
    expect(result.current).toEqual({ events: [prompt("a1")], failed: false });
    expect(load).toHaveBeenLastCalledWith("a1", expect.any(AbortSignal));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_STATS_POLL_MS);
    });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("stops fetching once no agent is given", async () => {
    const load = vi.fn(async () => [prompt("x")]);
    const { result, rerender } = renderHook(
      ({ agentId }) => useSubagentSteps(load, agentId),
      { initialProps: { agentId: "a1" as string | null } },
    );
    await act(async () => {});
    rerender({ agentId: null });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_STATS_POLL_MS * 3);
    });
    expect(load).toHaveBeenCalledTimes(1);
    expect(result.current).toEqual({ events: null, failed: false });
  });

  it("reports a failure while no fetch has answered, and keeps polling", async () => {
    const load = vi
      .fn<(agentId: string) => Promise<SessionEvent[]>>()
      .mockRejectedValueOnce(new Error("HTTP 503"))
      .mockResolvedValueOnce([prompt("later")])
      .mockRejectedValueOnce(new Error("HTTP 503"));
    const { result } = renderHook(() => useSubagentSteps(load, "a1"));
    await act(async () => {});
    expect(result.current).toEqual({ events: null, failed: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_STATS_POLL_MS);
    });
    expect(result.current).toEqual({
      events: [prompt("later")],
      failed: false,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_STATS_POLL_MS);
    });
    expect(load).toHaveBeenCalledTimes(3);
    expect(result.current).toEqual({
      events: [prompt("later")],
      failed: false,
    });
  });
});
