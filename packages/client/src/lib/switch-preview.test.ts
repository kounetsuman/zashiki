import { describe, expect, it } from "vitest";

import {
  blocksInput,
  currentScreenShown,
  interacted,
  LIVE,
  replayReady,
  replayStarted,
  SLOW_LOAD_MS,
  shouldReveal,
  slowLoad,
  switched,
  wheelLoadKind,
} from "./switch-preview.js";

describe("switching to a terminal with a cached screen", () => {
  const cached = switched("b", true, 1000);

  it("shows the cached screen without waiting or any loading indicator", () => {
    expect(cached.phase).toBe("cached");
    expect(slowLoad(cached, 1000 + 10_000)).toBeNull();
  });

  it("keeps the cached screen once the history is rebuilt, until the viewer scrolls or types", () => {
    expect(shouldReveal(replayReady(cached))).toBe(false);
  });

  it("shows the live terminal at once when the viewer acts after the history is rebuilt", () => {
    const ready = replayReady(cached);
    const acted = interacted(ready, "live", 5000);
    expect(shouldReveal(acted)).toBe(true);
    expect(slowLoad(acted, 5000)).toBeNull();
  });

  it("shows nothing for a wait shorter than the threshold", () => {
    const acted = interacted(cached, "earlier", 2000);
    expect(slowLoad(acted, 2000 + SLOW_LOAD_MS - 1)).toBeNull();
    expect(shouldReveal(replayReady(acted))).toBe(true);
  });

  it("shows how long the viewer has waited once past the threshold", () => {
    const acted = interacted(cached, "earlier", 2000);
    expect(slowLoad(acted, 2000 + SLOW_LOAD_MS)).toEqual({
      cockpitTerminalId: "b",
      kind: "earlier",
      elapsedMs: SLOW_LOAD_MS,
    });
  });

  it("times the wait from the first action and points it where the latest one went", () => {
    const first = interacted(cached, "earlier", 2000);
    const then = interacted(first, "live", 2150);
    expect(slowLoad(then, 2300)).toEqual({
      cockpitTerminalId: "b",
      kind: "live",
      elapsedMs: 300,
    });
  });

  it("stops showing the wait once the history is rebuilt", () => {
    const acted = interacted(cached, "newer", 2000);
    expect(slowLoad(replayReady(acted), 9000)).toBeNull();
  });
});

describe("a cached screen showing the switched-to terminal's current screen", () => {
  const current = currentScreenShown(switched("b", true, 1000), "b");

  it("stays until the history is rebuilt behind it", () => {
    expect(shouldReveal(current)).toBe(false);
    expect(slowLoad(current, 1000 + 10_000)).toBeNull();
  });

  it("hands over to the live terminal once the history is rebuilt, without the viewer acting", () => {
    expect(shouldReveal(replayReady(current))).toBe(true);
  });

  it("is not taken from another terminal's screen", () => {
    const other = currentScreenShown(switched("b", true, 1000), "a");
    expect(shouldReveal(replayReady(other))).toBe(false);
  });

  it("leaves the live terminal alone", () => {
    expect(currentScreenShown(LIVE, "b")).toBe(LIVE);
  });
});

describe("switching to a terminal with no cached screen", () => {
  const blank = switched("c", false, 1000);

  it("waits for the live terminal without the viewer acting", () => {
    expect(shouldReveal(replayReady(blank))).toBe(true);
  });

  it("shows the wait for the live terminal once past the threshold", () => {
    expect(slowLoad(blank, 1000 + SLOW_LOAD_MS)?.kind).toBe("live");
  });
});

describe("a replay starting behind a ready cached screen", () => {
  it("holds the hand-over until that replay is rebuilt", () => {
    const ready = replayReady(switched("a", true, 0));
    const restarted = interacted(replayStarted(ready), "live", 10);
    expect(shouldReveal(restarted)).toBe(false);
    expect(shouldReveal(replayReady(restarted))).toBe(true);
  });

  it("leaves the live terminal alone", () => {
    expect(replayStarted(LIVE)).toBe(LIVE);
  });
});

describe("the live terminal", () => {
  it("is left alone by actions and rebuilds", () => {
    expect(interacted(LIVE, "live", 0)).toBe(LIVE);
    expect(replayReady(LIVE)).toBe(LIVE);
    expect(shouldReveal(LIVE)).toBe(false);
    expect(slowLoad(LIVE, 0)).toBeNull();
  });
});

describe("wheelLoadKind", () => {
  it("asks for earlier history above when scrolling up, newer output below when scrolling down", () => {
    expect(wheelLoadKind(-3)).toBe("earlier");
    expect(wheelLoadKind(3)).toBe("newer");
  });
});

describe("blocking input while the hand-over is slow", () => {
  const cached = switched("b", true, 1000);

  it("lets input through while nothing is being waited for", () => {
    expect(blocksInput(cached, 1000 + 10_000)).toBe(false);
    expect(blocksInput(LIVE, 0)).toBe(false);
  });

  it("lets input through before the wait is shown, so keys typed meanwhile are not lost unseen", () => {
    const acted = interacted(cached, "earlier", 2000);
    expect(blocksInput(acted, 2000 + SLOW_LOAD_MS - 1)).toBe(false);
  });

  it("blocks input once the wait is shown", () => {
    const acted = interacted(cached, "earlier", 2000);
    expect(blocksInput(acted, 2000 + SLOW_LOAD_MS)).toBe(true);
  });

  it("blocks input while connecting to a terminal with no cached screen", () => {
    expect(blocksInput(switched("c", false, 3000), 3000 + SLOW_LOAD_MS)).toBe(
      true,
    );
  });

  it("lets input through again once the history is rebuilt", () => {
    const acted = interacted(cached, "earlier", 2000);
    expect(blocksInput(replayReady(acted), 2000 + SLOW_LOAD_MS)).toBe(false);
  });
});
