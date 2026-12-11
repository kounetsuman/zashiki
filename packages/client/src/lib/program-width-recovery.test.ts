import { describe, expect, it } from "vitest";
import {
  checkProgramWidth,
  NO_PROGRAM_WIDTH_RECOVERY,
  type ProgramWidthCheck,
  RECOVERY_COOLDOWN_MS,
} from "./program-width-recovery.js";

const WIDER: ProgramWidthCheck = {
  mismatch: true,
  claudeRunning: true,
  now: 0,
};
const FINE: ProgramWidthCheck = { ...WIDER, mismatch: false };

function run(...checks: ProgramWidthCheck[]) {
  let recovery = NO_PROGRAM_WIDTH_RECOVERY;
  return checks.map((check) => {
    const verdict = checkProgramWidth(recovery, check);
    recovery = verdict.next;
    return {
      act: verdict.act,
      report: verdict.report,
      unfixed: verdict.next.unfixed,
    };
  });
}

describe("program width recovery", () => {
  it("does nothing on a fine screen", () => {
    expect(run(FINE)).toEqual([{ act: "none", report: null, unfixed: false }]);
  });

  it("re-sends the size first, and reports a screen that recovers", () => {
    expect(run(WIDER, FINE)).toEqual([
      { act: "resize", report: "detected", unfixed: false },
      { act: "none", report: "recovered", unfixed: false },
    ]);
  });

  it("asks for a redraw when the size alone did not help, then gives up", () => {
    expect(run(WIDER, WIDER, WIDER, WIDER)).toEqual([
      { act: "resize", report: "detected", unfixed: false },
      { act: "redraw", report: null, unfixed: false },
      { act: "none", report: "unfixed", unfixed: true },
      { act: "none", report: null, unfixed: true },
    ]);
  });

  it("never asks a terminal without Claude Code to redraw", () => {
    const shell = { ...WIDER, claudeRunning: false };
    expect(run(shell, shell).map((v) => v.act)).toEqual(["resize", "none"]);
  });

  it("does not retry a mismatch that comes straight back", () => {
    const back = { ...WIDER, now: RECOVERY_COOLDOWN_MS - 1 };
    expect(run(WIDER, FINE, back).at(-1)).toEqual({
      act: "none",
      report: null,
      unfixed: true,
    });
  });

  it("retries a mismatch that comes back later", () => {
    const later = { ...WIDER, now: RECOVERY_COOLDOWN_MS };
    expect(run(WIDER, FINE, later).at(-1)?.act).toBe("resize");
  });
});
