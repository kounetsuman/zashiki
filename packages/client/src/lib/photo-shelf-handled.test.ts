import { describe, expect, it } from "vitest";
import {
  loadHandledMarks,
  PHOTO_SHELF_HANDLED_KEY,
  saveHandledMarks,
} from "./photo-shelf-handled.js";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

describe("photo shelf handled marks", () => {
  it("round-trips the mark per folder", () => {
    const storage = memoryStorage();
    saveHandledMarks(storage, { "~/Downloads": 123 });
    expect(loadHandledMarks(storage)).toEqual({ "~/Downloads": 123 });
  });

  it("reads absent, corrupt, or mistyped storage as no marks", () => {
    expect(loadHandledMarks(null)).toEqual({});
    expect(loadHandledMarks(memoryStorage())).toEqual({});
    expect(
      loadHandledMarks(memoryStorage({ [PHOTO_SHELF_HANDLED_KEY]: "{" })),
    ).toEqual({});
    expect(
      loadHandledMarks(
        memoryStorage({
          [PHOTO_SHELF_HANDLED_KEY]: JSON.stringify({ a: "x", b: 2 }),
        }),
      ),
    ).toEqual({ b: 2 });
  });
});
