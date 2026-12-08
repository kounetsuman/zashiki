import { describe, expect, it } from "vitest";

import { GESTURE_PAUSE_MS, wheelAfterOpening } from "./opening-gesture.js";

describe("wheelAfterOpening", () => {
  it("keeps the gesture going while wheel events follow each other closely", () => {
    let gesture = wheelAfterOpening(0, 10);
    expect(gesture).toBe(10);
    for (let now = 10; now <= 1000; now += 16)
      gesture = wheelAfterOpening(gesture, now);
    expect(gesture).toBe(1002 - 16);
  });

  it("ends the gesture at the first wheel event after a pause", () => {
    expect(wheelAfterOpening(100, 100 + GESTURE_PAUSE_MS)).toBeNull();
    expect(wheelAfterOpening(100, 100 + GESTURE_PAUSE_MS - 1)).toBe(
      100 + GESTURE_PAUSE_MS - 1,
    );
  });

  it("stays over once over", () => {
    expect(wheelAfterOpening(null, 5)).toBeNull();
  });
});
