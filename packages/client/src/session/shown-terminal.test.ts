import { describe, expect, it } from "vitest";
import { shownCockpitTerminalId } from "./shown-terminal.js";

describe("shownCockpitTerminalId", () => {
  it("is the selected terminal without live terminals", () => {
    expect(
      shownCockpitTerminalId({
        live: false,
        mainHeld: null,
        selected: "a",
        shownKept: undefined,
      }),
    ).toBe("a");
  });

  it("is the terminal the main frame holds in live mode", () => {
    expect(
      shownCockpitTerminalId({
        live: true,
        mainHeld: "b",
        selected: "a",
        shownKept: undefined,
      }),
    ).toBe("b");
  });

  it("is the kept frame's terminal when that frame is shown", () => {
    expect(
      shownCockpitTerminalId({
        live: true,
        mainHeld: "b",
        selected: "a",
        shownKept: "a",
      }),
    ).toBe("a");
  });
});
