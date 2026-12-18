// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { SessionTask } from "@zashiki/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_TASKS_POLL_MS, useSessionTasks } from "./useSessionTasks.js";

function task(id: string): SessionTask {
  return { id, subject: "Read", status: "pending" };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useSessionTasks", () => {
  it("fetches the active terminal's tasks at once and again every poll", async () => {
    const tasks = vi.fn(async (id: string) => [task(`${id}:0`)]);
    const api = { tasks };
    const { result } = renderHook(() => useSessionTasks(api, "t1"));
    await act(async () => {});
    expect(result.current).toEqual([task("t1:0")]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_TASKS_POLL_MS);
    });
    expect(tasks).toHaveBeenCalledTimes(2);
  });

  it("drops the previous terminal's tasks when another becomes active", async () => {
    let resolve: (value: SessionTask[]) => void = () => undefined;
    const tasks = vi
      .fn<(id: string) => Promise<SessionTask[]>>()
      .mockResolvedValueOnce([task("t1:0")])
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      );
    const api = { tasks };
    const { result, rerender } = renderHook(
      ({ id }) => useSessionTasks(api, id),
      { initialProps: { id: "t1" } },
    );
    await act(async () => {});
    expect(result.current).toHaveLength(1);

    rerender({ id: "t2" });
    expect(result.current).toBeUndefined();
    await act(async () => resolve([task("t2:0")]));
    expect(result.current).toEqual([task("t2:0")]);
  });

  it("tells a list still loading apart from a loaded empty one", async () => {
    let resolve: (value: SessionTask[]) => void = () => undefined;
    const tasks = vi.fn(
      () =>
        new Promise<SessionTask[]>((r) => {
          resolve = r;
        }),
    );
    const api = { tasks };
    const { result } = renderHook(() => useSessionTasks(api, "t1"));
    expect(result.current).toBeUndefined();
    await act(async () => resolve([]));
    expect(result.current).toEqual([]);
  });

  it("stays loading while the first fetch for the terminal fails", async () => {
    const tasks = vi
      .fn<(id: string) => Promise<SessionTask[]>>()
      .mockRejectedValueOnce(new Error("HTTP 500"))
      .mockResolvedValueOnce([]);
    const api = { tasks };
    const { result } = renderHook(() => useSessionTasks(api, "t1"));
    await act(async () => {});
    expect(result.current).toBeUndefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_TASKS_POLL_MS);
    });
    expect(result.current).toEqual([]);
  });

  it("keeps the last tasks when a poll fails", async () => {
    const tasks = vi
      .fn<(id: string) => Promise<SessionTask[]>>()
      .mockResolvedValueOnce([task("t1:0")])
      .mockRejectedValueOnce(new Error("HTTP 500"));
    const api = { tasks };
    const { result } = renderHook(() => useSessionTasks(api, "t1"));
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_TASKS_POLL_MS);
    });
    expect(tasks).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual([task("t1:0")]);
  });

  it("stops polling once unmounted and fetches nothing without a terminal", async () => {
    const tasks = vi.fn(async () => []);
    const api = { tasks };
    const { unmount } = renderHook(() => useSessionTasks(api, "t1"));
    await act(async () => {});
    unmount();
    await vi.advanceTimersByTimeAsync(SESSION_TASKS_POLL_MS * 3);
    expect(tasks).toHaveBeenCalledTimes(1);

    const idle = vi.fn(async () => []);
    const idleApi = { tasks: idle };
    renderHook(() => useSessionTasks(idleApi, null));
    await vi.advanceTimersByTimeAsync(SESSION_TASKS_POLL_MS * 3);
    expect(idle).not.toHaveBeenCalled();
  });
});
