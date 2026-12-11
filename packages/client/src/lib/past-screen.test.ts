import { describe, expect, it } from "vitest";

import {
  hasHistoryAbove,
  showsPastScreen,
  showsTop,
  wheelsPastTop,
} from "./past-screen.js";

describe("showsPastScreen", () => {
  it("is true once the view is scrolled up from the latest output, even by a line", () => {
    expect(
      showsPastScreen({ type: "normal", viewportY: 399, baseY: 400 }),
    ).toBe(true);
  });

  it("is false at the latest output", () => {
    expect(
      showsPastScreen({ type: "normal", viewportY: 400, baseY: 400 }),
    ).toBe(false);
  });

  it("is false for a terminal with no history yet", () => {
    expect(showsPastScreen({ type: "normal", viewportY: 0, baseY: 0 })).toBe(
      false,
    );
  });

  it("is false for a full-screen program, which has no history to scroll back into", () => {
    expect(
      showsPastScreen({ type: "alternate", viewportY: 0, baseY: 400 }),
    ).toBe(false);
  });
});

describe("hasHistoryAbove", () => {
  it("is true while history is left above the view, also at the latest output", () => {
    expect(
      hasHistoryAbove({ type: "normal", viewportY: 400, baseY: 400 }),
    ).toBe(true);
  });

  it("is false at the top of the history", () => {
    expect(hasHistoryAbove({ type: "normal", viewportY: 0, baseY: 400 })).toBe(
      false,
    );
  });

  it("is false for a full-screen program", () => {
    expect(
      hasHistoryAbove({ type: "alternate", viewportY: 3, baseY: 400 }),
    ).toBe(false);
  });
});

describe("showsTop", () => {
  it("is true at the top of a history and with none yet, but not for a full-screen program", () => {
    const top = { type: "normal", viewportY: 0, baseY: 400 } as const;
    expect(showsTop(top)).toBe(true);
    expect(showsTop({ ...top, baseY: 0 })).toBe(true);
    expect(showsTop({ ...top, viewportY: 1 })).toBe(false);
    expect(showsTop({ ...top, type: "alternate" })).toBe(false);
  });
});

describe("wheelsPastTop", () => {
  const top = { type: "normal", viewportY: 0, baseY: 400 } as const;

  it("is true for a wheel up at the top of the history, also with no history at all", () => {
    expect(wheelsPastTop({ deltaY: -3 }, top)).toBe(true);
    expect(
      wheelsPastTop({ deltaY: -3 }, { type: "normal", viewportY: 0, baseY: 0 }),
    ).toBe(true);
  });

  it("is false below the top, for a wheel down, and for a full-screen program", () => {
    expect(wheelsPastTop({ deltaY: -3 }, { ...top, viewportY: 1 })).toBe(false);
    expect(wheelsPastTop({ deltaY: 3 }, top)).toBe(false);
    expect(wheelsPastTop({ deltaY: -3 }, { ...top, type: "alternate" })).toBe(
      false,
    );
  });
});
