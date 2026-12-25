// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { SessionInfoPane } from "./SessionInfoPane.js";

afterEach(cleanup);

const pane = () =>
  screen.getByRole("region", { name: "セッションが動かしているもの" });
const items = () =>
  [...pane().querySelectorAll("li")].map((li) => li.textContent);

describe("SessionInfoPane", () => {
  it("stays in place with nothing in it", () => {
    render(<SessionInfoPane lines={[]} />);
    expect(items()).toEqual([]);
  });

  it("shows a stalled shell with why, a running one with how long, and the rest as a count", () => {
    render(
      <SessionInfoPane
        lines={[
          {
            kind: "stalledShell",
            key: "shell-a",
            command: "pnpm e2e",
            reason: { kind: "quiet", limitMin: 5, quietMs: 360_000 },
          },
          {
            kind: "shell",
            key: "shell-b",
            command: "pnpm dev",
            runningMs: 540_000,
          },
          { kind: "more", key: "more", count: 2 },
        ]}
      />,
    );
    expect(items()).toEqual([
      "terminalpnpm e2e出力なし 6m",
      "terminalpnpm dev9m",
      "more_horizほか2件",
    ]);
    expect(pane().querySelector(".sip-attention")?.textContent).toContain(
      "pnpm e2e",
    );
  });

  it("leads with the approval or the question the session waits on", () => {
    render(
      <SessionInfoPane
        lines={[
          {
            kind: "approval",
            key: "a",
            tool: "Bash",
            target: "pnpm add -D vitest",
          },
          {
            kind: "approval",
            key: "b",
            tool: "Edit",
            target: "src/migrate.ts",
          },
          {
            kind: "question",
            key: "c",
            text: "表とカードのどちらで並べますか？",
          },
        ]}
      />,
    );
    expect(items()).toEqual([
      "lockBash の実行の許可を待っていますpnpm add -D vitest",
      "lockEdit の許可を待っていますsrc/migrate.ts",
      "help質問に答えを待っています「表とカードのどちらで並べますか？」",
    ]);
    expect(pane().querySelectorAll(".sip-attention")).toHaveLength(3);
  });

  it("names a repeated line and a long run", () => {
    render(
      <SessionInfoPane
        lines={[
          {
            kind: "stalledShell",
            key: "shell-a",
            command: "retry",
            reason: { kind: "repeat", line: "waiting", count: 6 },
          },
          {
            kind: "stalledShell",
            key: "shell-b",
            command: "build",
            reason: { kind: "launch_age", limitMin: 20, ageMs: 1_500_000 },
          },
          { kind: "shell", key: "shell-c", command: "watch" },
        ]}
      />,
    );
    expect(items()).toEqual([
      "terminalretry同じ行 ×6",
      "terminalbuild起動から 25m",
      "terminalwatch",
    ]);
  });

  it("names a quiet subagent and shows the batch progress", () => {
    render(
      <SessionInfoPane
        nowMs={1_000_000}
        lines={[
          {
            kind: "quietSubagent",
            key: "quiet-0",
            label: "Fix the tests",
            quietSince: 1_000_000 - 180_000,
          },
          { kind: "quietSubagent", key: "quiet-1", quietSince: 1_000_000 },
          { kind: "subagentProgress", key: "progress", done: 3, total: 8 },
        ]}
      />,
    );
    expect(items()).toEqual([
      "hourglass_empty「Fix the tests」記録なし 3m",
      "hourglass_empty「サブエージェント」記録なし 0s",
      "robot_2サブエージェント 3/8 完了",
    ]);
    const bar = pane().querySelector("progress");
    expect([bar?.value, bar?.max]).toEqual([3, 8]);
  });
});
