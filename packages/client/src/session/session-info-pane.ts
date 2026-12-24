import type { StallReason, SubagentProgress } from "@zashiki/shared";

import { type BackgroundTaskRow, commandHead } from "./background-task-rows.js";

/** The pane's height in lines; it keeps this height even when it has less to show. */
export const SESSION_INFO_PANE_LINES = 3;

export type SessionInfoPaneLine =
  | { kind: "quietSubagent"; key: string; label?: string; quietSince: number }
  | {
      kind: "stalledShell";
      key: string;
      command: string;
      reason: StallReason;
    }
  | { kind: "subagentProgress"; key: string; done: number; total: number }
  | { kind: "shell"; key: string; command: string; runningMs?: number }
  | { kind: "more"; key: string; count: number };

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
  const key = `shell-${task.taskId}`;
  const command = commandHead(task.command);
  if (status.kind === "stalled")
    return {
      kind: "stalledShell",
      key,
      command,
      reason: leadingReason(status.reasons),
    };
  return {
    kind: "shell",
    key,
    command,
    ...(task.startedAt !== undefined && { runningMs: nowMs - task.startedAt }),
  };
}

function quietSubagentLines(
  progress: SubagentProgress | undefined,
): SessionInfoPaneLine[] {
  return (progress?.quiet ?? []).map((q, i) => ({
    kind: "quietSubagent",
    key: `quiet-${i}`,
    ...(q.label !== undefined && { label: q.label }),
    quietSince: q.quietSince,
  }));
}

function progressLines(
  progress: SubagentProgress | undefined,
): SessionInfoPaneLine[] {
  return progress === undefined
    ? []
    : [
        {
          kind: "subagentProgress",
          key: "progress",
          done: progress.done,
          total: progress.total,
        },
      ];
}

/**
 * What the pane under the session list shows for the active Cockpit Terminal, most urgent first:
 * quiet subagents, stalled background shells, the subagent batch's progress, then the shells still
 * running. Past three lines, the third counts the rest.
 */
export function sessionInfoPaneLines(
  rows: readonly BackgroundTaskRow[],
  cockpitTerminalId: string | null,
  nowMs: number,
  subagentProgress?: SubagentProgress,
): SessionInfoPaneLine[] {
  if (cockpitTerminalId === null) return [];
  const shells = rows
    .filter(
      (r) =>
        r.task.cockpitTerminalId === cockpitTerminalId &&
        (r.status.kind === "stalled" || r.status.kind === "running"),
    )
    .map((r) => shellLine(r, nowMs));
  const lines = [
    ...quietSubagentLines(subagentProgress),
    ...shells.filter((l) => l.kind === "stalledShell"),
    ...progressLines(subagentProgress),
    ...shells.filter((l) => l.kind === "shell"),
  ];
  if (lines.length <= SESSION_INFO_PANE_LINES) return lines;
  const shown = lines.slice(0, SESSION_INFO_PANE_LINES - 1);
  return [
    ...shown,
    { kind: "more", key: "more", count: lines.length - shown.length },
  ];
}
