// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { SessionCommitsResponse } from "@zashiki/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SESSION_COMMITS_POLL_MS,
  useSessionCommits,
} from "./useSessionCommits.js";

function response(sha: string): SessionCommitsResponse {
  return {
    commits: [
      {
        sha,
        shortSha: sha.slice(0, 7),
        subject: "Add",
        timestamp: 0,
        added: 1,
        removed: 0,
        pushed: false,
        merge: false,
      },
    ],
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useSessionCommits", () => {
  it("fetches the active terminal's commits at once and again every poll", async () => {
    const commits = vi.fn(async (id: string) => response(`${id}aaaaaaa`));
    const api = { commits };
    const { result } = renderHook(() => useSessionCommits(api, "t1"));
    await act(async () => {});
    expect(result.current).toEqual(response("t1aaaaaaa"));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_COMMITS_POLL_MS);
    });
    expect(commits).toHaveBeenCalledTimes(2);
  });

  it("asks for details only while they are wanted", async () => {
    const commits = vi.fn(
      async (
        _id: string,
        _signal?: AbortSignal,
        _options?: { details?: boolean },
      ) => response("aaaaaaa"),
    );
    const api = { commits };
    const { rerender } = renderHook(
      ({ details }) => useSessionCommits(api, "t1", details),
      { initialProps: { details: false } },
    );
    await act(async () => {});
    rerender({ details: true });
    await act(async () => {});
    expect(commits.mock.calls.map((call) => call[2])).toEqual([
      { details: false },
      { details: true },
    ]);
  });

  it("drops the previous terminal's commits when another becomes active", async () => {
    let resolve: (value: SessionCommitsResponse) => void = () => undefined;
    const commits = vi
      .fn<(id: string) => Promise<SessionCommitsResponse>>()
      .mockResolvedValueOnce(response("aaaaaaa"))
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      );
    const api = { commits };
    const { result, rerender } = renderHook(
      ({ id }) => useSessionCommits(api, id),
      { initialProps: { id: "t1" } },
    );
    await act(async () => {});
    expect(result.current.commits).toHaveLength(1);

    rerender({ id: "t2" });
    expect(result.current).toEqual({ commits: [] });
    await act(async () => resolve(response("bbbbbbb")));
    expect(result.current).toEqual(response("bbbbbbb"));
  });

  it("keeps the last commits when a poll fails", async () => {
    const commits = vi
      .fn<(id: string) => Promise<SessionCommitsResponse>>()
      .mockResolvedValueOnce(response("aaaaaaa"))
      .mockRejectedValueOnce(new Error("HTTP 500"));
    const api = { commits };
    const { result } = renderHook(() => useSessionCommits(api, "t1"));
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_COMMITS_POLL_MS);
    });
    expect(commits).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual(response("aaaaaaa"));
  });

  it("stops polling once unmounted and fetches nothing without a terminal", async () => {
    const commits = vi.fn(async () => ({ commits: [] }));
    const api = { commits };
    const { unmount } = renderHook(() => useSessionCommits(api, "t1"));
    await act(async () => {});
    unmount();
    await vi.advanceTimersByTimeAsync(SESSION_COMMITS_POLL_MS * 3);
    expect(commits).toHaveBeenCalledTimes(1);

    const idle = vi.fn(async () => ({ commits: [] }));
    renderHook(() => useSessionCommits({ commits: idle }, null));
    await vi.advanceTimersByTimeAsync(SESSION_COMMITS_POLL_MS * 3);
    expect(idle).not.toHaveBeenCalled();
  });
});
