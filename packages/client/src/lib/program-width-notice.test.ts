import { describe, expect, it } from "vitest";
import {
  NO_PROGRAM_WIDTH_NOTICE,
  nextProgramWidthNotice,
  type ProgramWidthNoticeEvent,
  showsProgramWidthNotice,
} from "./program-width-notice.js";

function shownAfter(...events: ProgramWidthNoticeEvent[]): boolean {
  return showsProgramWidthNotice(
    events.reduce(nextProgramWidthNotice, NO_PROGRAM_WIDTH_NOTICE),
  );
}

const MISMATCH = { kind: "checked", mismatch: true } as const;
const FINE = { kind: "checked", mismatch: false } as const;
const DISMISSED = { kind: "dismissed" } as const;
const SWITCHED = { kind: "terminalSwitched" } as const;

describe("program width notice", () => {
  it("shows while the screen shows the mismatch", () => {
    expect(shownAfter(MISMATCH)).toBe(true);
    expect(shownAfter(MISMATCH, MISMATCH)).toBe(true);
  });

  it("goes away once the screen is fine again", () => {
    expect(shownAfter(MISMATCH, FINE)).toBe(false);
  });

  it("stays closed after the viewer closes it, while the mismatch lasts", () => {
    expect(shownAfter(MISMATCH, DISMISSED, MISMATCH, MISMATCH)).toBe(false);
  });

  it("shows again for a mismatch that comes back after the screen was fine", () => {
    expect(shownAfter(MISMATCH, DISMISSED, FINE, MISMATCH)).toBe(true);
  });

  it("starts over for the terminal switched to", () => {
    expect(shownAfter(MISMATCH, SWITCHED)).toBe(false);
    expect(shownAfter(MISMATCH, DISMISSED, SWITCHED, MISMATCH)).toBe(true);
  });
});
