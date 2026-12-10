import type { CockpitTerminalInfo } from "@zashiki/shared";
import { describe, expect, it } from "vitest";
import { leftRows } from "./useClosingRows.js";

const row = (id: string, org = "kilo"): CockpitTerminalInfo =>
  ({ cockpitTerminalId: id, name: id, org }) as CockpitTerminalInfo;

describe("leftRows", () => {
  it("returns the rows that left, anchored below the row above them in their org", () => {
    const a = row("a");
    const b = row("b");
    const x = row("x", "delta");
    expect(leftRows([a, x, b], [a])).toEqual([
      {
        cockpitTerminalId: "x",
        cockpitTerminal: x,
        org: "delta",
        afterId: null,
        index: 0,
      },
      {
        cockpitTerminalId: "b",
        cockpitTerminal: b,
        org: "kilo",
        afterId: "a",
        index: 1,
      },
    ]);
  });

  it("returns nothing when no row left", () => {
    expect(leftRows([row("a")], [row("a"), row("b")])).toEqual([]);
  });
});
