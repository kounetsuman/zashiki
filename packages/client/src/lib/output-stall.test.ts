import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OUTPUT_STALL_MS, OutputStallWatch } from "./output-stall.js";

describe("OutputStallWatch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const watch = () => {
    const state = { hidden: false };
    const stalled = vi.fn();
    const watched = new OutputStallWatch({
      isHidden: () => state.hidden,
      stalled,
      now: () => Date.now(),
    });
    return { state, stalled, watched };
  };

  it("tells once of what is owed and makes no progress", () => {
    const { stalled, watched } = watch();
    watched.expect();
    vi.advanceTimersByTime(OUTPUT_STALL_MS);
    watched.expect();
    vi.advanceTimersByTime(OUTPUT_STALL_MS * 3);
    expect(stalled.mock.calls).toEqual([[OUTPUT_STALL_MS]]);
  });

  it("says nothing while progress keeps coming, or once nothing is owed", () => {
    const { stalled, watched } = watch();
    watched.expect();
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(OUTPUT_STALL_MS - 1);
      watched.progressed(true);
    }
    watched.progressed(false);
    vi.advanceTimersByTime(OUTPUT_STALL_MS * 2);
    expect(stalled).not.toHaveBeenCalled();
  });

  it("tells again of a stall after progress was made", () => {
    const { stalled, watched } = watch();
    watched.expect();
    vi.advanceTimersByTime(OUTPUT_STALL_MS);
    watched.progressed(true);
    vi.advanceTimersByTime(OUTPUT_STALL_MS);
    expect(stalled).toHaveBeenCalledTimes(2);
  });

  it("does not count the time the page is hidden", () => {
    const { state, stalled, watched } = watch();
    state.hidden = true;
    watched.expect();
    vi.advanceTimersByTime(OUTPUT_STALL_MS * 3);
    expect(stalled).not.toHaveBeenCalled();
    state.hidden = false;
    vi.advanceTimersByTime(OUTPUT_STALL_MS / 2);
    watched.seen();
    vi.advanceTimersByTime(OUTPUT_STALL_MS - 1);
    expect(stalled).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(stalled.mock.calls).toEqual([[OUTPUT_STALL_MS]]);
  });
});
