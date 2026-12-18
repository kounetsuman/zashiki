// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { SessionImage } from "@zashiki/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SESSION_IMAGES_POLL_MS,
  useSessionImages,
} from "./useSessionImages.js";

function image(key: string): SessionImage {
  return {
    key,
    tab: "pasted",
    source: "user",
    mediaType: "image/png",
    byteLength: 8,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useSessionImages", () => {
  it("fetches the active terminal's images at once and again every poll", async () => {
    const images = vi.fn(async (id: string) => [image(`${id}:0`)]);
    const api = { images };
    const { result } = renderHook(() => useSessionImages(api, "t1"));
    await act(async () => {});
    expect(result.current).toEqual([image("t1:0")]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_IMAGES_POLL_MS);
    });
    expect(images).toHaveBeenCalledTimes(2);
  });

  it("drops the previous terminal's images when another becomes active", async () => {
    let resolve: (value: SessionImage[]) => void = () => undefined;
    const images = vi
      .fn<(id: string) => Promise<SessionImage[]>>()
      .mockResolvedValueOnce([image("t1:0")])
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      );
    const api = { images };
    const { result, rerender } = renderHook(
      ({ id }) => useSessionImages(api, id),
      { initialProps: { id: "t1" } },
    );
    await act(async () => {});
    expect(result.current).toHaveLength(1);

    rerender({ id: "t2" });
    expect(result.current).toEqual([]);
    await act(async () => resolve([image("t2:0")]));
    expect(result.current).toEqual([image("t2:0")]);
  });

  it("keeps the last images when a poll fails", async () => {
    const images = vi
      .fn<(id: string) => Promise<SessionImage[]>>()
      .mockResolvedValueOnce([image("t1:0")])
      .mockRejectedValueOnce(new Error("HTTP 500"));
    const api = { images };
    const { result } = renderHook(() => useSessionImages(api, "t1"));
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_IMAGES_POLL_MS);
    });
    expect(images).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual([image("t1:0")]);
  });

  it("stops polling once unmounted and fetches nothing without a terminal", async () => {
    const images = vi.fn(async () => []);
    const api = { images };
    const { unmount } = renderHook(() => useSessionImages(api, "t1"));
    await act(async () => {});
    unmount();
    await vi.advanceTimersByTimeAsync(SESSION_IMAGES_POLL_MS * 3);
    expect(images).toHaveBeenCalledTimes(1);

    const idle = vi.fn(async () => []);
    const idleApi = { images: idle };
    renderHook(() => useSessionImages(idleApi, null));
    await vi.advanceTimersByTimeAsync(SESSION_IMAGES_POLL_MS * 3);
    expect(idle).not.toHaveBeenCalled();
  });
});
