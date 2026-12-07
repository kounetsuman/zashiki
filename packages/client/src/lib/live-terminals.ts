/** What xterm.js holds per cell of its buffer, measured in #595 (every row is stored at full width). */
export const XTERM_BYTES_PER_CELL = 12;

/** Used when the server cannot tell the machine's memory. */
export const ASSUMED_MACHINE_MEMORY_BYTES = 8 * 1024 ** 3;

export interface KeptTerminal {
  cockpitTerminalId: string;
  /** When it was last shown; the least recent one is let go first. */
  lastShown: number;
  /** Cells its xterm buffer holds (rows kept × cols). */
  cells: number;
}

export function liveTerminalBudgetBytes(
  machineMemoryBytes: number | null,
  percent: number,
): number {
  return (
    ((machineMemoryBytes ?? ASSUMED_MACHINE_MEMORY_BYTES) *
      Math.max(0, percent)) /
    100
  );
}

/**
 * The kept terminals to let go so the rest fit `budgetBytes`, least recently shown first. The one
 * shown is never let go, even when it alone is over the budget.
 */
export function terminalsToRelease(
  kept: readonly KeptTerminal[],
  shown: string | null,
  budgetBytes: number,
): string[] {
  let used = kept.reduce((sum, t) => sum + t.cells * XTERM_BYTES_PER_CELL, 0);
  const released: string[] = [];
  const oldestFirst = [...kept].sort((a, b) => a.lastShown - b.lastShown);
  for (const t of oldestFirst) {
    if (used <= budgetBytes) break;
    if (t.cockpitTerminalId === shown) continue;
    released.push(t.cockpitTerminalId);
    used -= t.cells * XTERM_BYTES_PER_CELL;
  }
  return released;
}
