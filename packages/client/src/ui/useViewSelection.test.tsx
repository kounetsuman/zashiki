// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useViewSelection } from "./useViewSelection.js";
import { VIEWS_SELECTED_KEY } from "./views.js";

function memStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

describe("useViewSelection", () => {
  it("starts closed when nothing is saved, and toggleLeftArea opens the first view", () => {
    const storage = memStorage();
    const { result } = renderHook(() => useViewSelection(storage));
    expect(result.current.selectedView).toBeNull();
    act(() => result.current.toggleLeftArea());
    expect(result.current.selectedView).toBe("activity");
    expect(storage.map.get(VIEWS_SELECTED_KEY)).toBe("activity");
  });

  it("starts closed when a removed view id is saved", () => {
    const storage = memStorage({ [VIEWS_SELECTED_KEY]: "explorer" });
    const { result } = renderHook(() => useViewSelection(storage));
    expect(result.current.selectedView).toBeNull();
  });

  it("toggleLeftArea closes the shown view and reopens the last one opened", () => {
    const storage = memStorage();
    const { result } = renderHook(() => useViewSelection(storage));
    act(() => result.current.handleSelectView("notification"));
    act(() => result.current.toggleLeftArea());
    expect(result.current.selectedView).toBeNull();
    expect(storage.map.get(VIEWS_SELECTED_KEY)).toBe("none");
    act(() => result.current.toggleLeftArea());
    expect(result.current.selectedView).toBe("notification");
  });

  it("remembers a view closed by reselecting it", () => {
    const { result } = renderHook(() => useViewSelection(memStorage()));
    act(() => result.current.handleSelectView("backgroundTasks"));
    act(() => result.current.handleSelectView("backgroundTasks"));
    expect(result.current.selectedView).toBeNull();
    act(() => result.current.toggleLeftArea());
    expect(result.current.selectedView).toBe("backgroundTasks");
  });

  it("reopens the view restored from storage after closing it", () => {
    const storage = memStorage({ [VIEWS_SELECTED_KEY]: "notification" });
    const { result } = renderHook(() => useViewSelection(storage));
    act(() => result.current.toggleLeftArea());
    expect(result.current.selectedView).toBeNull();
    act(() => result.current.toggleLeftArea());
    expect(result.current.selectedView).toBe("notification");
  });
});
