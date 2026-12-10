import { describe, expect, it } from "vitest";
import {
  initialPresence,
  newlyListed,
  presenceOnToggle,
  presenceSettled,
} from "./motion.js";

describe("initialPresence", () => {
  it("starts shown without motion, or entering when asked to appear", () => {
    expect(initialPresence(true, false)).toBe("shown");
    expect(initialPresence(true, true)).toBe("entering");
    expect(initialPresence(false, true)).toBe("gone");
  });
});

describe("presenceOnToggle", () => {
  it("opens into entering and closes into exiting", () => {
    expect(presenceOnToggle("gone", true)).toBe("entering");
    expect(presenceOnToggle("shown", false)).toBe("exiting");
  });

  it("reverses a motion that is still running", () => {
    expect(presenceOnToggle("exiting", true)).toBe("entering");
    expect(presenceOnToggle("entering", false)).toBe("exiting");
  });

  it("keeps a settled state when the value did not change", () => {
    expect(presenceOnToggle("shown", true)).toBe("shown");
    expect(presenceOnToggle("gone", false)).toBe("gone");
  });
});

describe("presenceSettled", () => {
  it("ends entering as shown and exiting as gone", () => {
    expect(presenceSettled("entering")).toBe("shown");
    expect(presenceSettled("exiting")).toBe("gone");
    expect(presenceSettled("shown")).toBe("shown");
  });
});

describe("newlyListed", () => {
  it("treats nothing as new until a list has been seen", () => {
    expect(newlyListed(null, ["a", "b"])).toEqual(new Set());
  });

  it("returns the ids that were not in the seen list", () => {
    expect(newlyListed(new Set(["a"]), ["a", "b"])).toEqual(new Set(["b"]));
  });
});
