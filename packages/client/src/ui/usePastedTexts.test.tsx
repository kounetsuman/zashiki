// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { PastedText } from "@zashiki/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PASTED_TEXTS_POLL_MS, usePastedTexts } from "./usePastedTexts.js";

function pasted(key: string): PastedText {
  return { key, pasteNumber: 1, lineCount: 2, preview: ["a"], timestamp: 1 };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("usePastedTexts", () => {
  it("fetches the active terminal's pasted texts at once and again every poll", async () => {
    const pastedTexts = vi.fn(async (id: string) => [pasted(`${id}:0`)]);
    const api = { pastedTexts };
    const { result } = renderHook(() => usePastedTexts(api, "t1"));
    await act(async () => {});
    expect(result.current).toEqual([pasted("t1:0")]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PASTED_TEXTS_POLL_MS);
    });
    expect(pastedTexts).toHaveBeenCalledTimes(2);
  });

  it("drops the previous terminal's pasted texts when another becomes active", async () => {
    let resolve: (value: PastedText[]) => void = () => undefined;
    const pastedTexts = vi
      .fn<(id: string) => Promise<PastedText[]>>()
      .mockResolvedValueOnce([pasted("t1:0")])
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      );
    const api = { pastedTexts };
    const { result, rerender } = renderHook(
      ({ id }) => usePastedTexts(api, id),
      { initialProps: { id: "t1" } },
    );
    await act(async () => {});
    expect(result.current).toHaveLength(1);

    rerender({ id: "t2" });
    expect(result.current).toEqual([]);
    await act(async () => resolve([pasted("t2:0")]));
    expect(result.current).toEqual([pasted("t2:0")]);
  });

  it("keeps the last pasted texts when a poll fails", async () => {
    const pastedTexts = vi
      .fn<(id: string) => Promise<PastedText[]>>()
      .mockResolvedValueOnce([pasted("t1:0")])
      .mockRejectedValueOnce(new Error("HTTP 500"));
    const api = { pastedTexts };
    const { result } = renderHook(() => usePastedTexts(api, "t1"));
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PASTED_TEXTS_POLL_MS);
    });
    expect(pastedTexts).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual([pasted("t1:0")]);
  });

  it("stops polling once unmounted and fetches nothing without a terminal", async () => {
    const pastedTexts = vi.fn(async () => []);
    const api = { pastedTexts };
    const { unmount } = renderHook(() => usePastedTexts(api, "t1"));
    await act(async () => {});
    unmount();
    await vi.advanceTimersByTimeAsync(PASTED_TEXTS_POLL_MS * 3);
    expect(pastedTexts).toHaveBeenCalledTimes(1);

    const idle = vi.fn(async () => []);
    const idleApi = { pastedTexts: idle };
    renderHook(() => usePastedTexts(idleApi, null));
    await vi.advanceTimersByTimeAsync(PASTED_TEXTS_POLL_MS * 3);
    expect(idle).not.toHaveBeenCalled();
  });
});
