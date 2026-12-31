// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { SessionEvent } from "@zashiki/shared";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fmtClock } from "../session/session-stats.js";
import {
  SessionInfoModal,
  type TimelineRowRequest,
} from "./SessionInfoModal.js";
import { SESSION_INFO_TABS, type SessionInfoTab } from "./useSessionInfoTab.js";
import type { EventsLoader } from "./useSessionStats.js";

afterEach(cleanup);

const EVENTS: SessionEvent[] = [
  { at: 1, kind: "prompt", text: "fix the build" },
  {
    at: 2,
    kind: "read",
    tool: "Read",
    text: "src/a.ts",
    target: "src/a.ts",
    outcome: "ok",
  },
  {
    at: 3,
    kind: "command",
    tool: "Bash",
    text: "pnpm test",
    target: "pnpm test",
    outcome: "failed",
    durationMs: 1_500,
  },
  {
    at: 4,
    kind: "command",
    tool: "Bash",
    text: "git push -f",
    target: "git push",
    outcome: "denied",
    deniedBy: "hook",
  },
  {
    at: 5,
    kind: "web",
    tool: "WebFetch",
    text: "https://docs.rs/",
    domains: ["docs.rs"],
    outcome: "ok",
  },
  {
    at: 6,
    kind: "compaction",
    text: "auto",
    preTokens: 162_000,
    postTokens: 31_000,
  },
];

function Harness({
  id = "t1",
  events = EVENTS,
  initialTab = "stats",
  onCopy = () => undefined,
  onClose = () => undefined,
  loadSteps,
  timelineRowRequest,
  onWentToTimelineRow,
}: {
  id?: string;
  events?: SessionEvent[] | null;
  initialTab?: SessionInfoTab;
  onCopy?: (text: string) => void;
  onClose?: () => void;
  loadSteps?: EventsLoader;
  timelineRowRequest?: TimelineRowRequest | null;
  onWentToTimelineRow?: () => void;
}) {
  const [tab, setTab] = useState<SessionInfoTab>(initialTab);
  return (
    <SessionInfoModal
      cockpitTerminalId={id}
      sessionTitle="my session"
      tabs={SESSION_INFO_TABS}
      counts={{ links: 3, images: 0, pastedTexts: 2, commits: 1 }}
      tab={tab}
      onTab={setTab}
      onClose={onClose}
      links={[]}
      onCopyLink={() => undefined}
      images={[]}
      imageUrl={(key) => key}
      onOpenImage={() => undefined}
      pastedTexts={[]}
      onCopyPastedText={() => undefined}
      onOpenPastedText={() => undefined}
      commits={{ commits: [] }}
      onCopyCommit={() => undefined}
      onOpenCommit={() => undefined}
      statsEvents={events}
      onCopyStatsRow={onCopy}
      loadSubagentSteps={loadSteps}
      timelineRowRequest={timelineRowRequest}
      onWentToTimelineRow={onWentToTimelineRow}
    />
  );
}

function renderModal(events: SessionEvent[] | null = EVENTS, onCopy = vi.fn()) {
  render(<Harness events={events} onCopy={onCopy} />);
  return { onCopy };
}

function mainTab(name: RegExp) {
  return within(
    screen.getByRole("tablist", { name: "セッションの情報の種類" }),
  ).getByRole("tab", { name });
}

const selected = (name: RegExp) => mainTab(name).getAttribute("aria-selected");

const timelineTexts = () =>
  [...document.querySelectorAll(".sst-event .sst-text")].map(
    (el) => el.textContent,
  );

describe("SessionInfoModal stats and timeline", () => {
  it("copies a Timeline row's full text without opening anything else", () => {
    const { onCopy } = renderModal();
    fireEvent.click(mainTab(/タイムライン/));
    fireEvent.click(
      screen.getByRole("button", { name: "コピー: https://docs.rs/" }),
    );
    expect(onCopy).toHaveBeenCalledExactlyOnceWith("https://docs.rs/");
  });

  it("copies the whole text of a Timeline row that shows only its first line", () => {
    const { onCopy } = renderModal([
      {
        at: 1,
        kind: "command",
        tool: "Bash",
        text: "cat <<'EOF'",
        fullText: "cat <<'EOF'\nhello\nEOF",
        target: "cat",
        outcome: "ok",
      },
    ]);
    fireEvent.click(mainTab(/タイムライン/));
    fireEvent.click(
      screen.getByRole("button", { name: /^コピー: cat <<'EOF'/ }),
    );
    expect(onCopy).toHaveBeenCalledExactlyOnceWith("cat <<'EOF'\nhello\nEOF");
  });

  it("copies a Summary row's key without narrowing the Timeline", () => {
    const { onCopy } = renderModal();
    const commands = screen.getByRole("region", { name: "コマンド" });
    fireEvent.click(
      within(commands).getByRole("button", { name: "コピー: pnpm test" }),
    );
    expect(onCopy).toHaveBeenCalledExactlyOnceWith("pnpm test");
    expect(selected(/統計/)).toBe("true");
  });

  it("opens on the Summary with the four groups", () => {
    renderModal();
    expect(screen.getByText("my session")).toBeTruthy();
    expect(selected(/統計/)).toBe("true");
    for (const name of ["ファイル", "コマンド", "外部アクセス", "拒否"]) {
      expect(screen.getByRole("region", { name })).toBeTruthy();
    }
    const commands = screen.getByRole("region", { name: "コマンド" });
    expect(
      within(commands).getByText("2 コマンド · 実行 2 · 失敗 1"),
    ).toBeTruthy();
  });

  it("switches to the Timeline with every event in order", () => {
    renderModal();
    fireEvent.click(mainTab(/タイムライン/));
    expect(timelineTexts()).toEqual([
      "fix the build",
      "src/a.ts",
      "pnpm test",
      "git push -f",
      "https://docs.rs/",
    ]);
    expect(
      screen.getByText("コンテキスト圧縮 · 162.0k → 31.0k トークン"),
    ).toBeTruthy();
  });

  it("mutes an interrupted call instead of flagging it", () => {
    renderModal([
      {
        at: 1,
        kind: "command",
        tool: "Bash",
        text: "sleep 99",
        target: "sleep",
        outcome: "interrupted",
      },
    ]);
    fireEvent.click(mainTab(/タイムライン/));
    const row = document.querySelector(".sst-event") as HTMLElement;
    expect(row.classList.contains("sst-event-interrupted")).toBe(true);
    expect(row.classList.contains("sst-event-flagged")).toBe(false);
    expect(row.querySelector(".sst-meta")?.textContent).toBe("中断");
  });

  it("leaves out a compaction's missing token count", () => {
    renderModal([
      { at: 1, kind: "compaction", text: "auto", preTokens: 162_000 },
      { at: 2, kind: "compaction", text: "auto", postTokens: 31_000 },
      { at: 3, kind: "compaction", text: "auto" },
    ]);
    fireEvent.click(mainTab(/タイムライン/));
    expect(
      [...document.querySelectorAll(".sst-divider")].map(
        (el) => el.textContent,
      ),
    ).toEqual([
      "コンテキスト圧縮 · 162.0k トークンから",
      "コンテキスト圧縮 · 31.0k トークンへ",
      "コンテキスト圧縮",
    ]);
  });

  it("highlights failed and denied rows only", () => {
    renderModal();
    fireEvent.click(mainTab(/タイムライン/));
    const flagged = [
      ...document.querySelectorAll(".sst-event-flagged .sst-text"),
    ].map((el) => el.textContent);
    expect(flagged).toEqual(["pnpm test", "git push -f"]);
  });

  it("a Summary row opens the Timeline narrowed to it, and its chip clears the narrowing", () => {
    renderModal();
    const files = screen.getByRole("region", { name: "ファイル" });
    fireEvent.click(within(files).getByRole("button", { name: /^src\/a\.ts/ }));
    expect(selected(/タイムライン/)).toBe("true");
    expect(timelineTexts()).toEqual(["src/a.ts"]);

    fireEvent.click(
      screen.getByRole("button", { name: "絞り込みを外す: src/a.ts" }),
    );
    expect(
      screen.queryByRole("button", { name: "絞り込みを外す: src/a.ts" }),
    ).toBeNull();
    expect(timelineTexts()).toEqual(["src/a.ts"]);
    expect(
      screen
        .getByRole("button", { name: /^ファイル/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("a filter chip narrows the Timeline to its group", () => {
    renderModal();
    fireEvent.click(mainTab(/タイムライン/));
    fireEvent.click(screen.getByRole("button", { name: /^拒否/ }));
    expect(timelineTexts()).toEqual(["git push -f"]);
  });

  it("drops the Timeline narrowing when another Cockpit Terminal becomes active", () => {
    const { rerender } = render(<Harness id="t1" />);
    const files = screen.getByRole("region", { name: "ファイル" });
    fireEvent.click(within(files).getByRole("button", { name: /^src\/a\.ts/ }));
    rerender(<Harness id="t2" initialTab="timeline" />);
    expect(selected(/タイムライン/)).toBe("true");
    expect(
      screen.queryByRole("button", { name: "絞り込みを外す: src/a.ts" }),
    ).toBeNull();
  });

  it("the External card moves to the Links tab", () => {
    renderModal();
    fireEvent.click(screen.getByRole("button", { name: "すべてのリンク →" }));
    expect(selected(/リンク/)).toBe("true");
  });

  const THINKING: SessionEvent[] = [
    { at: 1, kind: "prompt", text: "fix the login" },
    {
      at: 2,
      kind: "thinking",
      text: "Check src/auth.ts first.",
      fullText: "Check src/auth.ts first.\nThen run the tests.",
    },
    {
      at: 3,
      kind: "read",
      tool: "Read",
      text: "src/auth.ts",
      target: "src/auth.ts",
      outcome: "ok",
    },
  ];

  const thinkingRow = () =>
    screen.getByRole("button", {
      name: /^\d\d:\d\d:\d\d\s*考え\s*Check src\/auth\.ts first\./,
    });

  it("shows a thinking as a one-line row labeled as such, not as running", () => {
    renderModal(THINKING);
    fireEvent.click(mainTab(/タイムライン/));
    expect(timelineTexts()).toEqual([
      "fix the login",
      "Check src/auth.ts first.",
      "src/auth.ts",
    ]);
    const row = document.querySelector(".sst-kind-thinking") as HTMLElement;
    expect(row.querySelector(".sst-kind")?.textContent).toBe("考え");
    expect(row.textContent).not.toContain("実行中");
    expect(thinkingRow().getAttribute("aria-expanded")).toBe("false");
    expect(row.querySelector(".sst-full-text")).toBeNull();
  });

  it("opens a thinking's whole text on click and closes it on a second click", () => {
    renderModal(THINKING);
    fireEvent.click(mainTab(/タイムライン/));
    fireEvent.click(thinkingRow());
    expect(thinkingRow().getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(".sst-full-text")?.textContent).toBe(
      "Check src/auth.ts first.\nThen run the tests.",
    );
    fireEvent.click(thinkingRow());
    expect(thinkingRow().getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector(".sst-full-text")).toBeNull();
  });

  it("copies a thinking's whole text", () => {
    const { onCopy } = renderModal(THINKING);
    fireEvent.click(mainTab(/タイムライン/));
    fireEvent.click(
      screen.getByRole("button", { name: /^コピー: Check src\/auth\.ts/ }),
    );
    expect(onCopy).toHaveBeenCalledExactlyOnceWith(
      "Check src/auth.ts first.\nThen run the tests.",
    );
    expect(thinkingRow().getAttribute("aria-expanded")).toBe("false");
  });

  it("names a thinking's buttons by its first line, even when open, and still copies the whole text", () => {
    const { onCopy } = renderModal(THINKING);
    fireEvent.click(mainTab(/タイムライン/));
    fireEvent.click(thinkingRow());
    const row = document.querySelector(".sst-kind-thinking") as HTMLElement;
    const names = within(row)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? "");
    expect(names).toHaveLength(2);
    for (const name of names) {
      expect(name).toContain("Check src/auth.ts first.");
      expect(name).not.toContain("Then run the tests.");
    }
    fireEvent.click(
      within(row).getByRole("button", { name: /^コピー: Check src\/auth\.ts/ }),
    );
    expect(onCopy).toHaveBeenCalledExactlyOnceWith(
      "Check src/auth.ts first.\nThen run the tests.",
    );
  });

  it("shows an open thinking's whole text outside its toggle, so clicking the text keeps it open", () => {
    renderModal(THINKING);
    fireEvent.click(mainTab(/タイムライン/));
    fireEvent.click(thinkingRow());
    const fullText = document.querySelector(".sst-full-text") as HTMLElement;
    expect(thinkingRow().contains(fullText)).toBe(false);
    fireEvent.click(fullText);
    expect(thinkingRow().getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(".sst-full-text")?.textContent).toBe(
      "Check src/auth.ts first.\nThen run the tests.",
    );
    expect(timelineTexts()).toEqual([
      "fix the login",
      "Check src/auth.ts first.",
      "src/auth.ts",
    ]);
  });

  it("an open thinking stays open, and only it, across filter chips", () => {
    const sameTime: SessionEvent[] = [
      {
        at: 7,
        kind: "read",
        tool: "Read",
        text: "src/a.ts",
        target: "src/a.ts",
        outcome: "ok",
      },
      { at: 7, kind: "thinking", text: "Plan the first step." },
      {
        at: 7,
        kind: "read",
        tool: "Read",
        text: "src/b.ts",
        target: "src/b.ts",
        outcome: "ok",
      },
      { at: 7, kind: "thinking", text: "Plan the second step." },
    ];
    const thought = (text: string) =>
      screen.getByRole("button", {
        name: new RegExp(`^\\d\\d:\\d\\d:\\d\\d\\s*考え\\s*${text}`),
      });
    renderModal(sameTime);
    fireEvent.click(mainTab(/タイムライン/));
    fireEvent.click(thought("Plan the first step\\."));
    fireEvent.click(screen.getByRole("button", { name: /^考え2/ }));
    expect(
      thought("Plan the first step\\.").getAttribute("aria-expanded"),
    ).toBe("true");
    expect(
      thought("Plan the second step\\.").getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("the thinking chip, last with its count, narrows the Timeline to thinking", () => {
    renderModal(THINKING);
    fireEvent.click(mainTab(/タイムライン/));
    const chips = within(
      screen.getByRole("toolbar", { name: "絞り込み" }),
    ).getAllByRole("button");
    expect(chips.map((chip) => chip.textContent)).toEqual([
      "すべて3",
      "ファイル1",
      "コマンド0",
      "外部0",
      "拒否0",
      "考え1",
    ]);
    fireEvent.click(screen.getByRole("button", { name: /^考え1/ }));
    expect(timelineTexts()).toEqual(["Check src/auth.ts first."]);
  });

  const SUBAGENTS: SessionEvent[] = [
    { at: 1_000, kind: "prompt", text: "review acme-api" },
    {
      at: 2_000,
      kind: "subagent",
      tool: "Agent",
      text: "Explore acme-api",
      agentId: "a1",
    },
    {
      at: 3_000,
      kind: "subagent",
      tool: "Agent",
      text: "Plan the change",
      outcome: "ok",
    },
  ];

  const STEPS: Record<string, SessionEvent[]> = {
    a1: [
      { at: 500, kind: "prompt", text: "copied from before the call" },
      {
        at: 2_000,
        kind: "subagent",
        tool: "Agent",
        text: "Explore acme-api",
      },
      { at: 2_001, kind: "prompt", text: "Explore acme-api" },
      {
        at: 2_100,
        kind: "read",
        tool: "Read",
        text: "src/routes.ts",
        target: "src/routes.ts",
        outcome: "ok",
      },
      {
        at: 2_200,
        kind: "subagent",
        tool: "Agent",
        text: "Check the tests",
        agentId: "a2",
      },
    ],
    a2: [
      {
        at: 2_300,
        kind: "command",
        tool: "Bash",
        text: "pnpm test",
        target: "pnpm test",
        outcome: "ok",
      },
    ],
  };

  function renderSubagents(events: SessionEvent[] = SUBAGENTS) {
    const loadSteps = vi.fn(async (agentId: string) => STEPS[agentId] ?? []);
    render(
      <Harness events={events} initialTab="timeline" loadSteps={loadSteps} />,
    );
    return { loadSteps };
  }

  const subagentRow = (text: string) =>
    screen.getByRole("button", {
      name: new RegExp(`^\\d\\d:\\d\\d:\\d\\d\\s*サブエージェント\\s*${text}`),
    });

  const rowOf = (button: HTMLElement) => button.closest("li") as HTMLElement;

  const stepTexts = (row: HTMLElement) =>
    [...row.querySelectorAll(":scope > .sst-steps > .sst-event .sst-text")].map(
      (el) => el.textContent,
    );

  it("marks a subagent row that names its agent as one that opens, and no other", () => {
    renderSubagents();
    expect(subagentRow("Explore acme-api").getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(
      rowOf(subagentRow("Explore acme-api")).querySelector(".sst-steps-marker"),
    ).not.toBeNull();
    const plain = document.querySelectorAll(
      ".sst-kind-subagent",
    )[1] as HTMLElement;
    expect(plain.querySelector("[aria-expanded]")).toBeNull();
    expect(plain.querySelector(".sst-steps-marker")).toBeNull();
    expect(timelineTexts()).toEqual([
      "review acme-api",
      "Explore acme-api",
      "Plan the change",
    ]);
  });

  it("opens a subagent row to show its own steps after its call, indented under it", async () => {
    const { loadSteps } = renderSubagents();
    fireEvent.click(subagentRow("Explore acme-api"));
    expect(subagentRow("Explore acme-api").getAttribute("aria-expanded")).toBe(
      "true",
    );
    const row = rowOf(subagentRow("Explore acme-api"));
    expect(within(row).getByText("読み込み中…")).toBeTruthy();
    expect(
      await within(row).findByRole("list", {
        name: "Explore acme-apiの手順",
      }),
    ).toBeTruthy();
    expect(loadSteps).toHaveBeenCalledWith("a1", expect.any(AbortSignal));
    expect(stepTexts(row)).toEqual([
      "Explore acme-api",
      "src/routes.ts",
      "Check the tests",
    ]);

    fireEvent.click(subagentRow("Explore acme-api"));
    expect(row.querySelector(".sst-steps")).toBeNull();
    expect(subagentRow("Explore acme-api").getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  it("opens a subagent row inside the steps the same way", async () => {
    const { loadSteps } = renderSubagents();
    fireEvent.click(subagentRow("Explore acme-api"));
    await screen.findByRole("list", { name: "Explore acme-apiの手順" });
    fireEvent.click(subagentRow("Check the tests"));
    const inner = rowOf(subagentRow("Check the tests"));
    await within(inner).findByRole("list", { name: "Check the testsの手順" });
    expect(loadSteps).toHaveBeenLastCalledWith("a2", expect.any(AbortSignal));
    expect(stepTexts(inner)).toEqual(["pnpm test"]);
  });

  it("says so when a subagent has no steps after its call yet", async () => {
    render(
      <Harness
        events={SUBAGENTS}
        initialTab="timeline"
        loadSteps={async () => [
          { at: 1, kind: "prompt", text: "copied from before the call" },
        ]}
      />,
    );
    fireEvent.click(subagentRow("Explore acme-api"));
    expect(
      await screen.findByText("このサブエージェントはまだ何もしていません"),
    ).toBeTruthy();
  });

  it("says so when a subagent's steps could not be loaded", async () => {
    render(
      <Harness
        events={SUBAGENTS}
        initialTab="timeline"
        loadSteps={async () => {
          throw new Error("HTTP 503");
        }}
      />,
    );
    fireEvent.click(subagentRow("Explore acme-api"));
    expect(
      await screen.findByText(
        "このサブエージェントの手順を読み込めませんでした",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("読み込み中…")).toBeNull();
  });

  it("filters only the rows of the session, showing an open subagent's steps whole", async () => {
    const denied: SessionEvent[] = [
      ...SUBAGENTS,
      {
        at: 4_000,
        kind: "subagent",
        tool: "Agent",
        text: "Rewrite acme-api",
        outcome: "denied",
        deniedBy: "user",
        agentId: "a3",
      },
    ];
    const loadSteps = vi.fn(
      async (): Promise<SessionEvent[]> => [
        {
          at: 4_100,
          kind: "read",
          tool: "Read",
          text: "src/app.ts",
          target: "src/app.ts",
          outcome: "ok",
        },
        { at: 4_200, kind: "thinking", text: "Keep the routes." },
      ],
    );
    render(
      <Harness events={denied} initialTab="timeline" loadSteps={loadSteps} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^拒否1/ }));
    fireEvent.click(subagentRow("Rewrite acme-api"));
    const row = rowOf(subagentRow("Rewrite acme-api"));
    await within(row).findByRole("list", { name: "Rewrite acme-apiの手順" });
    const sessionRows = [
      ...document.querySelectorAll(".sst-events:not(.sst-steps) > .sst-event"),
    ];
    expect(sessionRows).toEqual([row]);
    expect(stepTexts(row)).toEqual(["src/app.ts", "Keep the routes."]);
  });

  const failedRun = (text: string, at: number): SessionEvent => ({
    at,
    kind: "command",
    tool: "Bash",
    text,
    target: text.split(" ")[0],
    outcome: "failed",
  });

  const FAILING: SessionEvent[] = [
    { at: 1_000, kind: "prompt", text: "fix acme-api" },
    failedRun("pnpm test --filter acme", 2_000),
    {
      at: 2_500,
      kind: "read",
      tool: "Read",
      text: "src/app.ts",
      target: "src/app.ts",
      outcome: "ok",
    },
    failedRun("pnpm test --filter acme", 3_000),
    failedRun("pnpm test --filter acme", 4_000),
    failedRun("cat log > out && tail <out", 5_000),
    failedRun("cat log > out && tail <out", 6_000),
    failedRun("cat log > out && tail <out", 7_000),
    failedRun("cat log > out && tail <out", 8_000),
  ];

  const notices = () =>
    screen.queryByRole("list", { name: "続けて失敗しているコマンド" });

  const noticeTexts = () =>
    [...(notices()?.querySelectorAll(".sst-notice-text") ?? [])].map(
      (el) => el.textContent,
    );

  it("says under the filter chips which command failed several times in a row, newest first", () => {
    render(<Harness events={FAILING} initialTab="timeline" />);
    expect(screen.getByRole("toolbar").nextElementSibling).toBe(notices());
    expect(noticeTexts()).toEqual([
      "cat log > out && tail <outが4回続けて失敗しました",
      "pnpm test --filter acmeが3回続けて失敗しました",
    ]);
    const command = notices()?.querySelector(".sst-notice-command");
    expect(command?.textContent).toBe("cat log > out && tail <out");
  });

  it.each([
    "sort <in >out",
    "grep '<i>' x",
    'grep "<Trans" src >hits',
    "echo </cmd> done",
    "echo {{times}}",
  ])("shows the command %s as it was run", (text) => {
    render(
      <Harness
        events={[1_000, 2_000, 3_000].map((at) => failedRun(text, at))}
        initialTab="timeline"
      />,
    );
    expect(noticeTexts()).toEqual([`${text}が3回続けて失敗しました`]);
    expect(notices()?.querySelector(".sst-notice-command")?.textContent).toBe(
      text,
    );
  });

  it("shows the whole text of a cut command when the pointer rests on it", () => {
    const cut = (at: number) => ({
      ...failedRun("for f in *.log; do …", at),
      fullText: "for f in *.log; do\n  tail $f\ndone",
    });
    render(
      <Harness
        events={[cut(1_000), cut(2_000), cut(3_000)]}
        initialTab="timeline"
      />,
    );
    const command = notices()?.querySelector(".sst-notice-command");
    expect(command?.textContent).toBe("for f in *.log; do …");
    expect(command?.getAttribute("title")).toBe(
      "for f in *.log; do\n  tail $f\ndone",
    );
  });

  it("names each button to go to a row by its command", () => {
    render(<Harness events={FAILING} initialTab="timeline" />);
    expect(
      within(notices() as HTMLElement)
        .getAllByRole("button")
        .map((button) => [
          button.textContent,
          button.getAttribute("aria-label"),
        ]),
    ).toEqual([
      ["その行へ", "その行へ: cat log > out && tail <out"],
      ["その行へ", "その行へ: pnpm test --filter acme"],
    ]);
  });

  it("keeps the notices whatever the Timeline is narrowed to", () => {
    render(<Harness events={FAILING} initialTab="timeline" />);
    fireEvent.click(screen.getByRole("button", { name: /^考え/ }));
    expect(noticeTexts()).toHaveLength(2);
  });

  it("shows no notice when no command failed three times in a row", () => {
    renderModal();
    fireEvent.click(mainTab(/タイムライン/));
    expect(notices()).toBeNull();
  });

  it("goes to the first row of a run of failures, showing every row", () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    render(<Harness events={FAILING} />);
    const files = screen.getByRole("region", { name: "ファイル" });
    fireEvent.click(
      within(files).getByRole("button", { name: /^src\/app\.ts/ }),
    );
    expect(timelineTexts()).toEqual(["src/app.ts"]);

    const notice = within(notices() as HTMLElement)
      .getByText("pnpm test --filter acme")
      .closest("li") as HTMLElement;
    fireEvent.click(
      within(notice).getByRole("button", {
        name: "その行へ: pnpm test --filter acme",
      }),
    );
    expect(
      screen
        .getByRole("button", { name: /^すべて/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.queryByRole("button", { name: "絞り込みを外す: src/app.ts" }),
    ).toBeNull();
    expect(timelineTexts()).toHaveLength(FAILING.length);
    expect(scrolled).toHaveBeenCalledTimes(1);
    const target = scrolled.mock.contexts[0] as HTMLElement;
    expect(target.querySelector(".sst-time")?.textContent).toBe(
      fmtClock(2_000),
    );
    expect(target.querySelector(".sst-text")?.textContent).toBe(
      "pnpm test --filter acme",
    );
    scrolled.mockRestore();
  });

  it("goes to the row a request names once, showing every row", () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    const onWent = vi.fn();
    const { rerender } = render(
      <Harness
        events={FAILING}
        initialTab="timeline"
        onWentToTimelineRow={onWent}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^コマンド/ }));
    expect(timelineTexts()).not.toHaveLength(FAILING.length);
    expect(scrolled).not.toHaveBeenCalled();

    const request = { position: 2, at: 2_500, kind: "read" as const };
    rerender(
      <Harness
        events={FAILING}
        initialTab="timeline"
        timelineRowRequest={request}
        onWentToTimelineRow={onWent}
      />,
    );
    expect(
      screen
        .getByRole("button", { name: /^すべて/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(timelineTexts()).toHaveLength(FAILING.length);
    expect(onWent).toHaveBeenCalledTimes(1);
    expect(scrolled).toHaveBeenCalledTimes(1);
    const target = scrolled.mock.contexts[0] as HTMLElement;
    expect(target.querySelector(".sst-text")?.textContent).toBe("src/app.ts");

    rerender(
      <Harness
        events={FAILING}
        initialTab="timeline"
        timelineRowRequest={null}
        onWentToTimelineRow={onWent}
      />,
    );
    expect(scrolled).toHaveBeenCalledTimes(1);
    scrolled.mockRestore();
  });

  it("does not scroll when the event in the request's position is another one now", () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    const onWent = vi.fn();
    render(
      <Harness
        events={FAILING}
        initialTab="timeline"
        timelineRowRequest={{ position: 2, at: 9_000, kind: "read" }}
        onWentToTimelineRow={onWent}
      />,
    );
    expect(timelineTexts()).toHaveLength(FAILING.length);
    expect(onWent).toHaveBeenCalledTimes(1);
    expect(scrolled).not.toHaveBeenCalled();
    scrolled.mockRestore();
  });

  it("waits for newer events when the request's row is not loaded yet", () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    const onWent = vi.fn();
    const request = { position: 2, at: 2_500, kind: "read" as const };
    const { rerender } = render(
      <Harness
        events={FAILING.slice(0, 2)}
        initialTab="timeline"
        timelineRowRequest={request}
        onWentToTimelineRow={onWent}
      />,
    );
    expect(onWent).not.toHaveBeenCalled();
    expect(scrolled).not.toHaveBeenCalled();

    rerender(
      <Harness
        events={FAILING}
        initialTab="timeline"
        timelineRowRequest={request}
        onWentToTimelineRow={onWent}
      />,
    );
    expect(onWent).toHaveBeenCalledTimes(1);
    expect(scrolled).toHaveBeenCalledTimes(1);
    const target = scrolled.mock.contexts[0] as HTMLElement;
    expect(target.querySelector(".sst-text")?.textContent).toBe("src/app.ts");
    scrolled.mockRestore();
  });

  it("counts only the session's own commands, not an open subagent's steps", async () => {
    const steps = [5_100, 5_200, 5_300].map((at) =>
      failedRun("pnpm build", at),
    );
    render(
      <Harness
        events={SUBAGENTS}
        initialTab="timeline"
        loadSteps={async () => steps}
      />,
    );
    fireEvent.click(subagentRow("Explore acme-api"));
    await screen.findByRole("list", { name: "Explore acme-apiの手順" });
    expect(notices()).toBeNull();
  });

  it("shows an empty state without events and a loading state before the first answer", () => {
    renderModal([]);
    expect(
      screen.getByText("この Claude Session ではまだ何も起きていません"),
    ).toBeTruthy();
    cleanup();
    renderModal(null);
    expect(screen.getByText("読み込み中…")).toBeTruthy();
  });
});

describe("SessionInfoModal", () => {
  it("opens on the tab asked for, with the session's title", () => {
    render(<Harness initialTab="pastedTexts" />);
    expect(
      screen.getByRole("dialog", { name: "セッションの情報" }),
    ).toBeTruthy();
    expect(screen.getByText("my session")).toBeTruthy();
    expect(selected(/貼り付けたテキスト/)).toBe("true");
    expect(
      screen.getByText("この会話にはまだテキストを貼り付けていません"),
    ).toBeTruthy();
  });

  it("lists the six tabs in order, with counts where they have one", () => {
    render(<Harness />);
    const tabs = within(
      screen.getByRole("tablist", { name: "セッションの情報の種類" }),
    ).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "linkリンク3",
      "image画像0",
      "content_paste貼り付けたテキスト2",
      "commitコミット1",
      "query_stats統計",
      "timelineタイムライン",
    ]);
  });

  it("switches tabs without closing", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    fireEvent.click(mainTab(/コミット/));
    expect(selected(/コミット/)).toBe("true");
    expect(
      screen.getByText("この会話ではまだコミットしていません"),
    ).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes from its close button", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("SessionStats stylesheet", () => {
  const css = readFileSync(
    join(import.meta.dirname, "SessionStats.css"),
    "utf8",
  );
  const rule = (selector: string) =>
    css.match(new RegExp(`\\${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

  it("lets an open thought be selected, though the app chrome is not", () => {
    expect(rule(".sst-full-text")).toContain("user-select: text;");
  });

  it("lines a thinking row up with the columns of the other rows", () => {
    expect(rule(".sst-thinking")).toContain("grid-template-columns: subgrid;");
  });

  it("colours a repeated failure notice from the attention palette", () => {
    expect(rule(".sst-notice")).toContain(
      "background: var(--status-attention-bg);",
    );
    expect(rule(".sst-notice")).toContain(
      "border: 1px solid var(--status-attention-border);",
    );
    expect(rule(".sst-notice")).toContain("color: var(--status-attention);");
  });

  it("cuts a long command in a repeated failure notice short, never how many times it failed", () => {
    expect(rule(".sst-notice-text")).not.toContain("text-overflow");
    expect(rule(".sst-notice-text")).not.toContain("white-space: nowrap;");
    const command = rule(".sst-notice-command");
    expect(command).toContain("display: inline-block;");
    expect(command).toContain("max-width:");
    expect(command).toContain("overflow: hidden;");
    expect(command).toContain("text-overflow: ellipsis;");
    expect(command).toContain("white-space: nowrap;");
    expect(command).toContain("vertical-align: bottom;");
  });

  it("styles a failed or interrupted row by its outcome without the steps opened under it", () => {
    expect(css).not.toMatch(/\.sst-event-(interrupted|flagged)\s+\.sst-/);
    expect(rule(".sst-steps")).toContain("background: var(--modal-surface);");
  });
});
