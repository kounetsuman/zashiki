import { describe, expect, it } from "vitest";

import { memoLength } from "./memo.js";

describe("memoLength", () => {
  it("counts an emoji outside the BMP as one character, like the server", () => {
    expect("a😀".length).toBe(3);
    expect(memoLength("a😀")).toBe(2);
  });

  it("counts Japanese text one per character", () => {
    expect(memoLength("メモ")).toBe(2);
  });
});
