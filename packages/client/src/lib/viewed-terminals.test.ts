// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  announceWindowFocus,
  createViewedTerminals,
} from "./viewed-terminals.js";

describe("createViewedTerminals", () => {
  const stops: Array<() => void> = [];
  beforeEach(() => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
  });
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    vi.restoreAllMocks();
  });

  it("is the selected terminal while the main window has focus, else none", () => {
    const viewed = createViewedTerminals();
    const onFocus = vi.fn();
    stops.push(viewed.watch(onFocus));
    expect(viewed.ids("@1")).toEqual([]);
    vi.mocked(document.hasFocus).mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    expect(viewed.ids("@1")).toEqual(["@1"]);
    expect(viewed.ids(null)).toEqual([]);
    expect(onFocus).toHaveBeenCalled();
  });

  it("is a focused pop-out's own terminal, not the main window's, until it loses focus", async () => {
    const viewed = createViewedTerminals();
    const onFocus = vi.fn();
    stops.push(viewed.watch(onFocus));
    vi.mocked(document.hasFocus).mockReturnValueOnce(true);
    const closePopOut = announceWindowFocus("@2");
    await vi.waitFor(() => expect(viewed.ids("@1")).toEqual(["@2"]));
    expect(onFocus).toHaveBeenCalledOnce();
    closePopOut();
    await vi.waitFor(() => expect(viewed.ids("@1")).toEqual([]));
  });
});
