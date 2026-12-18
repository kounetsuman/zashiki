// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { SessionCommit, SessionCommitsResponse } from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionStatusFooter } from "./SessionStatusFooter.js";

afterEach(cleanup);

const AT_0911 = new Date(2026, 11, 18, 9, 11).getTime();
const AT_0930 = new Date(2026, 11, 18, 9, 30).getTime();
const AT_1002 = new Date(2026, 11, 18, 10, 2).getTime();

function commit(
  sha: string,
  subject: string,
  timestamp: number,
  pushed: boolean,
  branch?: string,
  merge = false,
): SessionCommit {
  return {
    sha,
    shortSha: sha.slice(0, 7),
    subject,
    branch,
    timestamp,
    added: 12,
    removed: 3,
    pushed,
    merge,
  };
}

const PUSHED = commit("1111111aaaa", "Add the list", AT_0911, true, "main");
const LOCAL = commit("2222222bbbb", "Fix the list", AT_0930, false, "main");
const NEWEST = commit("3333333cccc", "Name the list", AT_1002, false, "feat/x");

const COMMITS: SessionCommitsResponse = {
  commits: [PUSHED, LOCAL, NEWEST],
  pullRequest: {
    number: 7,
    url: "https://github.com/o/r/pull/7",
    title: "Show the list",
  },
};

function commitsButton() {
  return screen.getByRole("button", { name: "コミット" });
}

function popover() {
  return screen.queryByRole("dialog", { name: "コミット" });
}

function open(
  commits: SessionCommitsResponse = COMMITS,
  handlers: {
    onCopyCommit?: (commit: SessionCommit) => void;
    onOpenCommit?: (commit: SessionCommit) => void;
    onCommitsOpenChange?: (open: boolean) => void;
    onCommitsClosed?: () => void;
  } = {},
) {
  render(
    <SessionStatusFooter
      usage={null}
      commits={commits}
      onCopyCommit={handlers.onCopyCommit}
      onOpenCommit={handlers.onOpenCommit ?? vi.fn()}
      onCommitsOpenChange={handlers.onCommitsOpenChange}
      onCommitsClosed={handlers.onCommitsClosed}
    />,
  );
  fireEvent.click(commitsButton());
}

function group(name: string): HTMLElement {
  return within(popover() as HTMLElement).getByRole("region", { name });
}

function subjects(element: HTMLElement): string[] {
  return Array.from(element.querySelectorAll(".cm-subject")).map(
    (subject) => subject.textContent ?? "",
  );
}

describe("commits button", () => {
  it("shows how many commits were made, marked while one is not pushed", () => {
    render(
      <SessionStatusFooter
        usage={null}
        commits={COMMITS}
        onOpenCommit={vi.fn()}
      />,
    );
    const value = within(commitsButton()).getByText("3");
    expect(value.classList.contains("ss-val-attention")).toBe(true);
  });

  it("shows zero without marking it", () => {
    render(<SessionStatusFooter usage={null} onOpenCommit={vi.fn()} />);
    const value = within(commitsButton()).getByText("0");
    expect(value.classList.contains("ss-val-attention")).toBe(false);
  });

  it("is not offered without a way to open a commit", () => {
    render(<SessionStatusFooter usage={null} commits={COMMITS} />);
    expect(screen.queryByRole("button", { name: "コミット" })).toBeNull();
  });

  it("tells while the popover is open and hands focus back however it closes", () => {
    const closeBy = [
      () => fireEvent.click(screen.getByRole("button", { name: "閉じる" })),
      () => fireEvent.click(commitsButton()),
      () => fireEvent.keyDown(popover() as HTMLElement, { key: "Escape" }),
    ];
    for (const close of closeBy) {
      const onCommitsClosed = vi.fn();
      const onCommitsOpenChange = vi.fn();
      open(COMMITS, { onCommitsClosed, onCommitsOpenChange });
      expect(commitsButton().getAttribute("aria-expanded")).toBe("true");
      expect(onCommitsOpenChange).toHaveBeenLastCalledWith(true);
      close();
      expect(popover()).toBeNull();
      expect(onCommitsClosed).toHaveBeenCalledOnce();
      expect(onCommitsOpenChange).toHaveBeenLastCalledWith(false);
      cleanup();
    }
  });
});

describe("SessionCommitsPopover", () => {
  it("takes focus when it opens, has no tabs, and shows the latest commit's branch", () => {
    open();
    expect(document.activeElement).toBe(popover());
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(
      (popover() as HTMLElement).querySelector(".cm-branch")?.textContent,
    ).toContain("feat/x");
  });

  it("lists the commits not pushed first, each group newest first with its count", () => {
    open();
    const notPushed = group("pushしていない");
    expect(subjects(notPushed)).toEqual(["Name the list", "Fix the list"]);
    expect(within(notPushed).getByText("2")).toBeTruthy();
    const pushed = group("push済み");
    expect(subjects(pushed)).toEqual(["Add the list"]);
    expect(within(pushed).getByText("1")).toBeTruthy();
    const sections = (popover() as HTMLElement).querySelectorAll("section");
    expect(sections[0]?.getAttribute("aria-label")).toBe("pushしていない");
  });

  it("shows each commit's short hash, time and line counts", () => {
    open();
    const row = (popover() as HTMLElement).querySelector(
      ".cm-row",
    ) as HTMLElement;
    const detail = row.querySelector(".cm-detail") as HTMLElement;
    expect(detail.textContent).toContain("3333333 · 10:02");
    expect(within(detail).getByText("+12")).toBeTruthy();
    expect(within(detail).getByText("−3")).toBeTruthy();
  });

  it("labels a merge commit, and only that one", () => {
    const merge = commit(
      "4444444dddd",
      "Merge branch 'side'",
      AT_1002,
      false,
      "main",
      true,
    );
    open({ commits: [PUSHED, merge] });
    const rows = (popover() as HTMLElement).querySelectorAll(".cm-row");
    const labels = Array.from(rows).map(
      (row) => row.querySelector(".cm-merge")?.textContent ?? null,
    );
    expect(labels).toEqual(["マージ", null]);
  });

  it("leaves out a group without commits", () => {
    open({ commits: [PUSHED] });
    expect(
      within(popover() as HTMLElement).queryByRole("region", {
        name: "pushしていない",
      }),
    ).toBeNull();
  });

  it("says so when no commit has been made, and shows no branch", () => {
    open({ commits: [] });
    expect(
      screen.getByText("この会話ではまだコミットしていません"),
    ).toBeTruthy();
    expect((popover() as HTMLElement).querySelector(".cm-branch")).toBeNull();
  });

  it("opens a commit in the Viewer when its row is clicked", () => {
    const onOpenCommit = vi.fn();
    open(COMMITS, { onOpenCommit });
    fireEvent.click(screen.getByText("Fix the list"));
    expect(onOpenCommit).toHaveBeenCalledWith(LOCAL);
  });

  it("opens a commit from the keyboard through its row's button", () => {
    open();
    const row = (popover() as HTMLElement).querySelector(
      ".cm-row",
    ) as HTMLElement;
    const opener = within(row).getAllByRole("button")[0] as HTMLElement;
    expect(opener.contains(within(row).getByText("Name the list"))).toBe(true);
    expect(opener.getAttribute("title")).toBe("Viewerで開く");
  });

  it("copies a commit's hash from its row without opening it", () => {
    const onCopyCommit = vi.fn();
    const onOpenCommit = vi.fn();
    open(COMMITS, { onCopyCommit, onOpenCommit });
    const row = (popover() as HTMLElement).querySelector(
      ".cm-row",
    ) as HTMLElement;
    fireEvent.click(
      within(row).getByRole("button", { name: "ハッシュをコピー" }),
    );
    expect(onCopyCommit).toHaveBeenCalledWith(NEWEST);
    expect(onOpenCommit).not.toHaveBeenCalled();
  });

  it("links the pull request at the bottom by number and title", () => {
    open();
    const link = within(popover() as HTMLElement).getByRole("link");
    expect(link.getAttribute("href")).toBe("https://github.com/o/r/pull/7");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.textContent).toBe("#7Show the list");
  });

  it("shows the pull request's number alone until its title is known", () => {
    open({
      commits: [],
      pullRequest: { number: 7, url: "https://github.com/o/r/pull/7" },
    });
    expect(within(popover() as HTMLElement).getByRole("link").textContent).toBe(
      "#7",
    );
  });

  it("shows no pull request when none was created", () => {
    open({ commits: [PUSHED] });
    expect(within(popover() as HTMLElement).queryByRole("link")).toBeNull();
  });
});
