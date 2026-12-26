import type { BackgroundTask, BackgroundTaskStatus } from "@zashiki/shared";
import { describe, expect, it } from "vitest";

import type { BackgroundTaskRow } from "./background-task-rows.js";
import { sessionInfoPaneLines } from "./session-info-pane.js";

const NOW = 10_000_000;

function row(
  taskId: string,
  status: BackgroundTaskStatus,
  overrides: Partial<BackgroundTask> = {},
): BackgroundTaskRow {
  return {
    task: {
      cockpitTerminalId: "w1",
      org: "acme",
      repo: "api",
      cwd: "/repo",
      sid: "sid",
      taskId,
      kind: "shell",
      description: "",
      command: `cmd ${taskId}`,
      phase: status.kind === "stalled" ? "running" : status.kind,
      startedAt: NOW - 120_000,
      lastLineRepeats: 0,
      ...overrides,
    },
    status,
  };
}

const running: BackgroundTaskStatus = { kind: "running" };
const quiet: BackgroundTaskStatus = {
  kind: "stalled",
  reasons: [{ kind: "quiet", limitMin: 5, quietMs: 360_000 }],
};

describe("sessionInfoPaneLines", () => {
  it("is empty with no active session", () => {
    expect(sessionInfoPaneLines([row("a", running)], null, NOW)).toEqual([]);
  });

  it("lists only the active session's shells that are still going", () => {
    const rows = [
      row("a", running),
      row("b", running, { cockpitTerminalId: "w2" }),
      row("c", { kind: "ended", exitCode: 0 }),
      row("d", { kind: "disconnected" }),
    ];
    expect(sessionInfoPaneLines(rows, "w1", NOW).map((l) => l.key)).toEqual([
      "shell-a",
    ]);
  });

  it("puts a stalled shell before a running one, with the command's first line", () => {
    const rows = [
      row("run", running),
      row("stuck", quiet, { command: "pnpm e2e\n--headed" }),
    ];
    expect(sessionInfoPaneLines(rows, "w1", NOW)).toEqual([
      {
        kind: "stalledShell",
        key: "shell-stuck",
        command: "pnpm e2e",
        reason: { kind: "quiet", limitMin: 5, quietMs: 360_000 },
      },
      {
        kind: "shell",
        key: "shell-run",
        command: "cmd run",
        runningMs: 120_000,
      },
    ]);
  });

  it("names a stalled shell by its quiet time before a repeated line or its age", () => {
    const stalled: BackgroundTaskStatus = {
      kind: "stalled",
      reasons: [
        { kind: "launch_age", limitMin: 20, ageMs: 1_500_000 },
        { kind: "repeat", line: "retry", count: 6 },
        { kind: "quiet", limitMin: 5, quietMs: 400_000 },
      ],
    };
    const [line] = sessionInfoPaneLines([row("a", stalled)], "w1", NOW);
    expect(line).toMatchObject({ reason: { kind: "quiet" } });

    const noQuiet: BackgroundTaskStatus = {
      kind: "stalled",
      reasons: [
        { kind: "launch_age", limitMin: 20, ageMs: 1_500_000 },
        { kind: "repeat", line: "retry", count: 6 },
      ],
    };
    const [second] = sessionInfoPaneLines([row("a", noQuiet)], "w1", NOW);
    expect(second).toMatchObject({ reason: { kind: "repeat" } });
  });

  it("leaves out the running time of a shell with no start time", () => {
    const [line] = sessionInfoPaneLines(
      [row("a", running, { startedAt: undefined })],
      "w1",
      NOW,
    );
    expect(line).toEqual({ kind: "shell", key: "shell-a", command: "cmd a" });
  });

  it("shows three shells as they are", () => {
    const rows = ["a", "b", "c"].map((id) => row(id, running));
    expect(sessionInfoPaneLines(rows, "w1", NOW).map((l) => l.kind)).toEqual([
      "shell",
      "shell",
      "shell",
    ]);
  });

  it("folds everything past the second line into one line when there are more than three", () => {
    const rows = ["a", "b", "c", "d", "e"].map((id) => row(id, running));
    const lines = sessionInfoPaneLines(rows, "w1", NOW);
    expect(lines).toHaveLength(3);
    expect(lines[2]).toEqual({ kind: "more", key: "more", count: 3 });
  });

  it("leads with quiet subagents, then stalled shells, the batch progress and running shells", () => {
    const rows = [row("run", running), row("stuck", quiet)];
    const lines = sessionInfoPaneLines(rows, "w1", NOW, {
      subagentProgress: {
        done: 1,
        total: 3,
        quiet: [{ label: "Fix the tests", quietSince: NOW - 180_000 }],
      },
    });
    expect(lines.map((l) => l.kind)).toEqual([
      "quietSubagent",
      "stalledShell",
      "more",
    ]);
    expect(lines[0]).toEqual({
      kind: "quietSubagent",
      key: "quiet-0",
      label: "Fix the tests",
      quietSince: NOW - 180_000,
    });
    expect(lines[2]).toEqual({ kind: "more", key: "more", count: 2 });
  });

  it("shows the batch progress before running shells", () => {
    const lines = sessionInfoPaneLines([row("run", running)], "w1", NOW, {
      subagentProgress: { done: 3, total: 8, quiet: [] },
    });
    expect(lines).toEqual([
      { kind: "subagentProgress", key: "progress", done: 3, total: 8 },
      {
        kind: "shell",
        key: "shell-run",
        command: "cmd run",
        runningMs: 120_000,
      },
    ]);
  });

  it("shows nothing for subagents without a running batch", () => {
    expect(sessionInfoPaneLines([], "w1", NOW, {})).toEqual([]);
    expect(
      sessionInfoPaneLines([], null, NOW, {
        subagentProgress: { done: 1, total: 2, quiet: [] },
      }),
    ).toEqual([]);
  });

  it("leads with the approval the session waits on", () => {
    const lines = sessionInfoPaneLines([row("stuck", quiet)], "w1", NOW, {
      pendingPrompt: {
        kind: "approval",
        tool: "Edit",
        target: "src/migrate.ts",
      },
      subagentProgress: { done: 3, total: 8, quiet: [] },
    });
    expect(lines.map((l) => l.kind)).toEqual([
      "approval",
      "stalledShell",
      "subagentProgress",
    ]);
    expect(lines[0]).toEqual({
      kind: "approval",
      key: "pending",
      tool: "Edit",
      target: "src/migrate.ts",
    });
  });

  it("shows the question a session waits on", () => {
    expect(
      sessionInfoPaneLines([], "w1", NOW, {
        pendingPrompt: { kind: "question", text: "Table or cards?" },
      }),
    ).toEqual([{ kind: "question", key: "pending", text: "Table or cards?" }]);
  });
});
