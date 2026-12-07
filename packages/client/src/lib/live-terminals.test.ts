import { describe, expect, it } from "vitest";
import {
  ASSUMED_MACHINE_MEMORY_BYTES,
  type KeptTerminal,
  liveTerminalBudgetBytes,
  terminalsToRelease,
  XTERM_BYTES_PER_CELL,
} from "./live-terminals.js";

const MB = 1024 ** 2;
const kept = (id: string, lastShown: number, mb: number): KeptTerminal => ({
  cockpitTerminalId: id,
  lastShown,
  cells: (mb * MB) / XTERM_BYTES_PER_CELL,
});

describe("liveTerminalBudgetBytes", () => {
  it("is the given share of the machine's memory", () => {
    expect(liveTerminalBudgetBytes(16 * 1024 * MB, 5)).toBe(
      (16 * 1024 * MB * 5) / 100,
    );
  });

  it("assumes a machine's memory when the server cannot tell it", () => {
    expect(liveTerminalBudgetBytes(null, 10)).toBe(
      ASSUMED_MACHINE_MEMORY_BYTES / 10,
    );
  });
});

describe("terminalsToRelease", () => {
  it("lets nothing go within the budget", () => {
    expect(
      terminalsToRelease([kept("a", 1, 100), kept("b", 2, 100)], "b", 200 * MB),
    ).toEqual([]);
  });

  it("lets the least recently shown go first, until the rest fit", () => {
    expect(
      terminalsToRelease(
        [
          kept("a", 3, 100),
          kept("b", 1, 100),
          kept("c", 2, 100),
          kept("d", 4, 100),
        ],
        "d",
        250 * MB,
      ),
    ).toEqual(["b", "c"]);
  });

  it("never lets the shown one go, even alone over the budget", () => {
    expect(
      terminalsToRelease([kept("a", 1, 500), kept("b", 2, 10)], "a", 100 * MB),
    ).toEqual(["b"]);
  });
});
