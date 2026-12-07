export interface ProgramWidthNotice {
  mismatch: boolean;
  /** Closed by the viewer; stays closed until the screen stops showing the mismatch. */
  dismissed: boolean;
}

export type ProgramWidthNoticeEvent =
  | { kind: "checked"; mismatch: boolean }
  | { kind: "dismissed" }
  | { kind: "terminalSwitched" };

export const NO_PROGRAM_WIDTH_NOTICE: ProgramWidthNotice = {
  mismatch: false,
  dismissed: false,
};

export function nextProgramWidthNotice(
  notice: ProgramWidthNotice,
  event: ProgramWidthNoticeEvent,
): ProgramWidthNotice {
  if (event.kind === "terminalSwitched") return NO_PROGRAM_WIDTH_NOTICE;
  if (event.kind === "dismissed") return { ...notice, dismissed: true };
  if (!event.mismatch) return NO_PROGRAM_WIDTH_NOTICE;
  return notice.mismatch ? notice : { mismatch: true, dismissed: false };
}

export function showsProgramWidthNotice(notice: ProgramWidthNotice): boolean {
  return notice.mismatch && !notice.dismissed;
}
