export type ProgramWidthStep = "none" | "resize" | "redraw";

export interface ProgramWidthRecovery {
  /** What was last tried on the mismatch now on screen. */
  tried: ProgramWidthStep;
  /** Nothing is left to try on the mismatch now on screen; the viewer is asked instead. */
  unfixed: boolean;
  /** When a recovery last started, null before the first. */
  startedAt: number | null;
}

export interface ProgramWidthCheck {
  mismatch: boolean;
  claudeRunning: boolean;
  now: number;
}

export interface ProgramWidthVerdict {
  next: ProgramWidthRecovery;
  act: ProgramWidthStep;
  report: "detected" | "recovered" | "unfixed" | null;
}

export const NO_PROGRAM_WIDTH_RECOVERY: ProgramWidthRecovery = {
  tried: "none",
  unfixed: false,
  startedAt: null,
};

/** A mismatch back sooner than this is one the recovery does not hold against, so it is not retried. */
export const RECOVERY_COOLDOWN_MS = 30_000;

/** Decides what one look at the screen leads to. Each step is tried once per mismatch. */
export function checkProgramWidth(
  recovery: ProgramWidthRecovery,
  { mismatch, claudeRunning, now }: ProgramWidthCheck,
): ProgramWidthVerdict {
  const { tried, unfixed, startedAt } = recovery;
  if (!mismatch) {
    return {
      next: { ...NO_PROGRAM_WIDTH_RECOVERY, startedAt },
      act: "none",
      report: tried === "none" ? null : "recovered",
    };
  }
  if (unfixed) return { next: recovery, act: "none", report: null };
  if (tried === "none") {
    if (startedAt !== null && now - startedAt < RECOVERY_COOLDOWN_MS) {
      return {
        next: { ...recovery, unfixed: true },
        act: "none",
        report: null,
      };
    }
    return {
      next: { tried: "resize", unfixed: false, startedAt: now },
      act: "resize",
      report: "detected",
    };
  }
  if (tried === "resize" && claudeRunning) {
    return {
      next: { ...recovery, tried: "redraw" },
      act: "redraw",
      report: null,
    };
  }
  return {
    next: { ...recovery, unfixed: true },
    act: "none",
    report: "unfixed",
  };
}
