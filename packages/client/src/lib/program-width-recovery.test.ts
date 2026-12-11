import { describe, expect, it } from "vitest";
import {
  checkProgramWidth,
  NO_PROGRAM_WIDTH_RECOVERY,
  type ProgramWidthCheck,
  RECOVERY_WINDOW_MS,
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
    const { report } = verdict;
    return {
      act: verdict.act,
      report: report === null ? null : `${report.stage}:${report.tried}`,
      unfixed: verdict.next.unfixed,
    };
  });
}

describe("program width recovery", () => {
  it("does nothing on a fine screen", () => {
    expect(run(FINE)).toEqual([{ act: "none", report: null, unfixed: false }]);
  });

  it("re-sends the size first, and reports a screen that recovers once", () => {
    expect(run(WIDER, FINE, FINE)).toEqual([
      { act: "resize", report: "detected:none", unfixed: false },
      { act: "none", report: "recovered:resize", unfixed: false },
      { act: "none", report: null, unfixed: false },
    ]);
  });

  it("asks for a redraw when the size alone did not help, then gives up", () => {
    expect(run(WIDER, WIDER, WIDER, WIDER)).toEqual([
      { act: "resize", report: "detected:none", unfixed: false },
      { act: "redraw", report: null, unfixed: false },
      { act: "none", report: "unfixed:redraw", unfixed: true },
      { act: "none", report: null, unfixed: true },
    ]);
  });

  it("never asks a terminal without Claude Code to redraw", () => {
    const shell = { ...WIDER, claudeRunning: false };
    expect(run(shell, shell).map((v) => v.act)).toEqual(["resize", "none"]);
  });

  it("goes on with the next step when the mismatch comes straight back", () => {
    expect(run(WIDER, FINE, WIDER, FINE, WIDER)).toEqual([
      { act: "resize", report: "detected:none", unfixed: false },
      { act: "none", report: "recovered:resize", unfixed: false },
      { act: "redraw", report: "detected:resize", unfixed: false },
      { act: "none", report: "recovered:redraw", unfixed: false },
      { act: "none", report: "unfixed:redraw", unfixed: true },
    ]);
  });

  it("starts over for a mismatch that comes back later", () => {
    const later = { ...WIDER, now: RECOVERY_WINDOW_MS };
    expect(run(WIDER, FINE, later).at(-1)).toEqual({
      act: "resize",
      report: "detected:none",
      unfixed: false,
    });
  });

  it("asks for no second redraw right after one sent late in the window", () => {
    const late = { ...WIDER, now: RECOVERY_WINDOW_MS - 1 };
    const next = { ...WIDER, now: RECOVERY_WINDOW_MS + 1000 };
    expect(run(WIDER, FINE, late, next).map((v) => v.act)).toEqual([
      "resize",
      "none",
      "redraw",
      "none",
    ]);
  });

  it("starts over for a recovery left half way long ago", () => {
    const later = { ...WIDER, now: RECOVERY_WINDOW_MS };
    expect(run(WIDER, later).at(-1)?.act).toBe("resize");
  });
});
