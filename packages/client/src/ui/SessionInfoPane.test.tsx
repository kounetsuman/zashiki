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
            taskId: "a",
            command: "pnpm e2e",
            reason: { kind: "quiet", limitMin: 5, quietMs: 360_000 },
          },
          {
            kind: "shell",
            taskId: "b",
            command: "pnpm dev",
            runningMs: 540_000,
          },
          { kind: "more", count: 2 },
        ]}
      />,
    );
    expect(items()).toEqual([
      "terminalpnpm e2e出力なし 6m",
      "terminalpnpm dev9m",
      "more_horizほか2件のシェル",
    ]);
    expect(pane().querySelector(".sip-stalled")?.textContent).toContain(
      "pnpm e2e",
    );
  });

  it("names a repeated line and a long run", () => {
    render(
      <SessionInfoPane
        lines={[
          {
            kind: "stalledShell",
            taskId: "a",
            command: "retry",
            reason: { kind: "repeat", line: "waiting", count: 6 },
          },
          {
            kind: "stalledShell",
            taskId: "b",
            command: "build",
            reason: { kind: "launch_age", limitMin: 20, ageMs: 1_500_000 },
          },
          { kind: "shell", taskId: "c", command: "watch" },
        ]}
      />,
    );
    expect(items()).toEqual([
      "terminalretry同じ行 ×6",
      "terminalbuild起動から 25m",
      "terminalwatch",
    ]);
  });
});
