import { describe, expect, it } from "vitest";
import { scrollEdges } from "./scroll-edges.js";

describe("scrollEdges", () => {
  it("reports nothing hidden when the content fits", () => {
    expect(
      scrollEdges({ scrollTop: 0, scrollHeight: 300, clientHeight: 500 }),
    ).toEqual({ moreAbove: false, moreBelow: false });
  });

  it("reports nothing hidden when the content exactly fills the view", () => {
    expect(
      scrollEdges({ scrollTop: 0, scrollHeight: 500, clientHeight: 500 }),
    ).toEqual({ moreAbove: false, moreBelow: false });
  });

  it("reports only rows below at the top of an overflowing list", () => {
    expect(
      scrollEdges({ scrollTop: 0, scrollHeight: 700, clientHeight: 500 }),
    ).toEqual({ moreAbove: false, moreBelow: true });
  });

  it("reports rows on both sides in the middle", () => {
    expect(
      scrollEdges({ scrollTop: 100, scrollHeight: 700, clientHeight: 500 }),
    ).toEqual({ moreAbove: true, moreBelow: true });
  });

  it("reports only rows above at the end", () => {
    expect(
      scrollEdges({ scrollTop: 200, scrollHeight: 700, clientHeight: 500 }),
    ).toEqual({ moreAbove: true, moreBelow: false });
  });

  it("treats a sub-pixel remainder at either end as the end", () => {
    expect(
      scrollEdges({ scrollTop: 0.5, scrollHeight: 700, clientHeight: 500 }),
    ).toEqual({ moreAbove: false, moreBelow: true });
    expect(
      scrollEdges({ scrollTop: 199.5, scrollHeight: 700, clientHeight: 500 }),
    ).toEqual({ moreAbove: true, moreBelow: false });
  });
});
