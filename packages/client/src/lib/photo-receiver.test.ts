import { describe, expect, it } from "vitest";

import { photoSetupText, qrModules } from "./photo-receiver.js";

describe("photoSetupText", () => {
  it("holds the url and token under the keys the Shortcut reads", () => {
    const text = photoSetupText("http://100.64.0.1:8890/api/photos", "tok");
    expect(JSON.parse(text)).toEqual({
      url: "http://100.64.0.1:8890/api/photos",
      token: "tok",
    });
  });
});

describe("qrModules", () => {
  it("makes a square code with the three finder patterns in the corners", () => {
    const modules = qrModules("http://100.64.0.1:8890/api/photos");
    const size = modules.length;
    expect(size).toBeGreaterThanOrEqual(21);
    expect(modules.every((row) => row.length === size)).toBe(true);
    for (const [row, col] of [
      [0, 0],
      [0, size - 7],
      [size - 7, 0],
    ] as const) {
      expect(modules[row]?.slice(col, col + 7).every(Boolean)).toBe(true);
    }
  });

  it("grows with the text", () => {
    const long = qrModules(
      photoSetupText("http://100.64.0.1:8890/api/photos", "x".repeat(64)),
    );
    expect(long.length).toBeGreaterThan(qrModules("a").length);
  });
});
