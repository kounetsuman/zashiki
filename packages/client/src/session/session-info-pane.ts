import type { StallReason } from "@zashiki/shared";

import { type BackgroundTaskRow, commandHead } from "./background-task-rows.js";

/** The pane's height in lines; it keeps this height even when it has less to show. */
export const SESSION_INFO_PANE_LINES = 3;

export type SessionInfoPaneLine =
  | {
      kind: "stalledShell";
      taskId: string;
      command: string;
      reason: StallReason;
    }
  | { kind: "shell"; taskId: string; command: string; runningMs?: number }
  | { kind: "more"; count: number };

const REASON_ORDER: Record<StallReason["kind"], number> = {
  quiet: 0,
  repeat: 1,
  launch_age: 2,
};

function leadingReason(reasons: readonly StallReason[]): StallReason {
  return [...reasons].sort(
    (a, b) => REASON_ORDER[a.kind] - REASON_ORDER[b.kind],
  )[0] as StallReason;
}

function shellLine(row: BackgroundTaskRow, nowMs: number): SessionInfoPaneLine {
  const { task, status } = row;
  const command = commandHead(task.command);
  if (status.kind === "stalled")
    return {
      kind: "stalledShell",
      taskId: task.taskId,
      command,
      reason: leadingReason(status.reasons),
    };
  return {
    kind: "shell",
    taskId: task.taskId,
    command,
    ...(task.startedAt !== undefined && { runningMs: nowMs - task.startedAt }),
  };
}

/**
 * What the pane under the session list shows for the active Cockpit Terminal: its background shells
 * that are still going, stalled ones first. Past three, the third line counts the rest.
 */
export function sessionInfoPaneLines(
  rows: readonly BackgroundTaskRow[],
  cockpitTerminalId: string | null,
  nowMs: number,
): SessionInfoPaneLine[] {
  if (cockpitTerminalId === null) return [];
  const shells = rows
    .filter(
      (r) =>
        r.task.cockpitTerminalId === cockpitTerminalId &&
        (r.status.kind === "stalled" || r.status.kind === "running"),
    )
    .sort(
      (a, b) =>
        Number(b.status.kind === "stalled") -
        Number(a.status.kind === "stalled"),
    )
    .map((r) => shellLine(r, nowMs));
  if (shells.length <= SESSION_INFO_PANE_LINES) return shells;
  const shown = shells.slice(0, SESSION_INFO_PANE_LINES - 1);
  return [...shown, { kind: "more", count: shells.length - shown.length }];
}
