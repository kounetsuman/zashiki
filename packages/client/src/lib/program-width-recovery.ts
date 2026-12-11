export type ProgramWidthStep = "none" | "resize" | "redraw";

export interface ProgramWidthRecovery {
  broken: boolean;
  /** Both steps failed on the mismatch now on screen; the viewer is asked instead. */
  unfixed: boolean;
  /** The last step tried, at `startedAt`. */
  tried: ProgramWidthStep;
  startedAt: number;
}

export interface ProgramWidthCheck {
  mismatch: boolean;
  claudeRunning: boolean;
  now: number;
}

export interface ProgramWidthVerdict {
  next: ProgramWidthRecovery;
  act: ProgramWidthStep;
  report: {
    stage: "detected" | "recovered" | "unfixed";
    tried: ProgramWidthStep;
  } | null;
}

export const NO_PROGRAM_WIDTH_RECOVERY: ProgramWidthRecovery = {
  broken: false,
  unfixed: false,
  tried: "none",
  startedAt: Number.NEGATIVE_INFINITY,
};

/** Each step is tried once in this long, so a mismatch that keeps coming back ends in the notice. */
export const RECOVERY_WINDOW_MS = 30_000;

export function recoveryEnded(
  recovery: ProgramWidthRecovery,
  now: number,
): boolean {
  return now - recovery.startedAt >= RECOVERY_WINDOW_MS;
}

/** Decides what one look at the screen leads to. */
export function checkProgramWidth(
  recovery: ProgramWidthRecovery,
  { mismatch, claudeRunning, now }: ProgramWidthCheck,
): ProgramWidthVerdict {
  const { broken, unfixed, tried } = recovery;
  if (!mismatch) {
    return {
      next: { ...recovery, broken: false, unfixed: false },
      act: "none",
      report: broken ? { stage: "recovered", tried } : null,
    };
  }
  if (unfixed) return { next: recovery, act: "none", report: null };
  if (recoveryEnded(recovery, now)) {
    return {
      next: { broken: true, unfixed: false, tried: "resize", startedAt: now },
      act: "resize",
      report: { stage: "detected", tried: "none" },
    };
  }
  if (tried === "resize" && claudeRunning) {
    return {
      next: { broken: true, unfixed: false, tried: "redraw", startedAt: now },
      act: "redraw",
      report: broken ? null : { stage: "detected", tried },
    };
  }
  return {
    next: { ...recovery, broken: true, unfixed: true },
    act: "none",
    report: { stage: "unfixed", tried },
  };
}
