// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  clampMenuPos,
  FIRST_VIEW,
  isViewId,
  loadSelectedView,
  saveSelectedView,
  toggledLeftAreaView,
  VIEW_DEFS,
  VIEWS_SELECTED_KEY,
  type ViewDef,
} from "./views.js";

function memStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

describe("views pure logic", () => {
  it("VIEW_DEFS has activity/backgroundTasks/notification with unique ids and shortcuts (help and settings are modals, not switchable views; cockpitTerminals are always fixed and not included)", () => {
    const ids = VIEW_DEFS.map((d: ViewDef) => d.id);
    const keys = VIEW_DEFS.map((d: ViewDef) => d.shortcutKey);
    expect(ids).toEqual(["activity", "backgroundTasks", "notification"]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("FIRST_VIEW is the first entry of VIEW_DEFS (activity)", () => {
    expect(FIRST_VIEW).toBe("activity");
    expect(FIRST_VIEW).toBe(VIEW_DEFS[0]?.id);
  });

  it("isViewId is true only for VIEW_DEFS ids and false otherwise", () => {
    expect(isViewId("activity")).toBe(true);
    expect(isViewId("notification")).toBe(true);
    expect(isViewId("explorer")).toBe(false);
    expect(isViewId("search")).toBe(false);
    expect(isViewId("sourceControl")).toBe(false);
    expect(isViewId("help")).toBe(false);
    expect(isViewId("sessions")).toBe(false);
    expect(isViewId("settings")).toBe(false);
    expect(isViewId("bogus")).toBe(false);
    expect(isViewId("")).toBe(false);
    expect(isViewId(null)).toBe(false);
    expect(isViewId(undefined)).toBe(false);
    expect(isViewId(42)).toBe(false);
  });

  it("loadSelectedView: storage=null starts closed", () => {
    expect(loadSelectedView(null)).toBeNull();
  });

  it("loadSelectedView: a missing key starts closed", () => {
    expect(loadSelectedView(memStorage())).toBeNull();
  });

  it("loadSelectedView: reads a valid saved id", () => {
    const s = memStorage({ [VIEWS_SELECTED_KEY]: "activity" });
    expect(loadSelectedView(s)).toBe("activity");
  });

  it("loadSelectedView: ids that are no longer views start closed", () => {
    for (const raw of [
      "explorer",
      "search",
      "sourceControl",
      "sessions",
      "settings",
      "help",
      "bogus",
    ]) {
      expect(loadSelectedView(memStorage({ [VIEWS_SELECTED_KEY]: raw }))).toBe(
        null,
      );
    }
  });

  it("loadSelectedView: does not read the legacy key zk.views.visibility (only the new key)", () => {
    const s = memStorage({
      "zk.views.visibility": JSON.stringify({ activity: true }),
    });
    expect(loadSelectedView(s)).toBeNull();
  });

  it("round-trips through saveSelectedView → loadSelectedView (saved as a raw id string)", () => {
    const s = memStorage();
    saveSelectedView(s, "notification");
    expect(s.map.get(VIEWS_SELECTED_KEY)).toBe("notification");
    expect(loadSelectedView(s)).toBe("notification");
  });

  it("saveSelectedView(storage=null) does not throw", () => {
    expect(() => saveSelectedView(null, "activity")).not.toThrow();
  });

  it("saves the closed state (null) as `none` and reads it back as null", () => {
    const s = memStorage();
    saveSelectedView(s, null);
    expect(s.map.get(VIEWS_SELECTED_KEY)).toBe("none");
    expect(loadSelectedView(s)).toBeNull();
  });
});

describe("toggledLeftAreaView (Cmd+B)", () => {
  it("closes an open view", () => {
    expect(toggledLeftAreaView("notification", "activity")).toBeNull();
    expect(toggledLeftAreaView("activity", null)).toBeNull();
  });

  it("reopens the view last opened in this app session", () => {
    expect(toggledLeftAreaView(null, "backgroundTasks")).toBe(
      "backgroundTasks",
    );
  });

  it("opens FIRST_VIEW when no view has been opened yet", () => {
    expect(toggledLeftAreaView(null, null)).toBe(FIRST_VIEW);
  });
});

describe("clampMenuPos (clamps the right-click menu within the viewport)", () => {
  it("returns coordinates inside the viewport unchanged", () => {
    expect(clampMenuPos(10, 20)).toEqual({ x: 10, y: 20 });
  });

  it("pulls coordinates past the right/bottom edge back in by the menu width/height", () => {
    const { innerWidth, innerHeight } = window;
    const r = clampMenuPos(innerWidth + 100, innerHeight + 100, 2);
    expect(r.x).toBe(innerWidth - 200);
    expect(r.y).toBe(innerHeight - (12 + 2 * 28));
    expect(r.x).toBeLessThanOrEqual(innerWidth);
    expect(r.y).toBeLessThanOrEqual(innerHeight);
  });

  it("increases the downward clamp margin as the item count grows", () => {
    const y = window.innerHeight + 100;
    const one = clampMenuPos(0, y, 1).y;
    const two = clampMenuPos(0, y, 2).y;
    expect(two).toBeLessThan(one);
  });

  it("rounds negative coordinates to 0", () => {
    expect(clampMenuPos(-50, -50)).toEqual({ x: 0, y: 0 });
  });

  it("keeps a wider menu as far from the right edge as its width", () => {
    const r = clampMenuPos(window.innerWidth - 10, 0, 1, 320);
    expect(r.x).toBe(window.innerWidth - 320);
  });
});
