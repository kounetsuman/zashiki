// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { announceWindowFocus, createForeground } from "./foreground.js";

describe("foreground", () => {
  const stops: Array<() => void> = [];
  beforeEach(() => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
  });
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    vi.restoreAllMocks();
  });

  it("follows the main window's own focus", () => {
    const foreground = createForeground();
    const onFocus = vi.fn();
    stops.push(foreground.watch(onFocus));
    expect(foreground.isForeground()).toBe(false);
    vi.mocked(document.hasFocus).mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    expect(foreground.isForeground()).toBe(true);
    expect(onFocus).toHaveBeenCalled();
  });

  it("counts a focused pop-out window until it loses focus or closes", async () => {
    const foreground = createForeground();
    const onFocus = vi.fn();
    stops.push(foreground.watch(onFocus));
    vi.mocked(document.hasFocus).mockReturnValueOnce(true);
    const closePopOut = announceWindowFocus("@1");
    await vi.waitFor(() => expect(foreground.isForeground()).toBe(true));
    expect(onFocus).toHaveBeenCalledOnce();
    closePopOut();
    await vi.waitFor(() => expect(foreground.isForeground()).toBe(false));
  });
});
