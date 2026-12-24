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

import { SessionCommitsSection } from "./SessionCommitsSection.js";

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

function show(
  { commits, pullRequest }: SessionCommitsResponse = COMMITS,
  onCopy = vi.fn(),
  onOpen = vi.fn(),
) {
  const { container } = render(
    <SessionCommitsSection
      commits={commits}
      pullRequest={pullRequest}
      onCopy={onCopy}
      onOpen={onOpen}
    />,
  );
  return { container, onCopy, onOpen };
}

function group(section: HTMLElement, name: string): HTMLElement {
  return within(section).getByRole("region", { name });
}

function subjects(element: HTMLElement): string[] {
  return Array.from(element.querySelectorAll(".cm-subject")).map(
    (subject) => subject.textContent ?? "",
  );
}

describe("SessionCommitsSection", () => {
  it("has no tabs and shows the latest commit's branch", () => {
    const { container } = show();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(container.querySelector(".cm-branch")?.textContent).toContain(
      "feat/x",
    );
  });

  it("lists the commits not pushed first, each group newest first with its count", () => {
    const { container } = show();
    const notPushed = group(container, "pushしていない");
    expect(subjects(notPushed)).toEqual(["Name the list", "Fix the list"]);
    expect(within(notPushed).getByText("2")).toBeTruthy();
    const pushed = group(container, "push済み");
    expect(subjects(pushed)).toEqual(["Add the list"]);
    expect(within(pushed).getByText("1")).toBeTruthy();
    const sections = container.querySelectorAll("section");
    expect(sections[0]?.getAttribute("aria-label")).toBe("pushしていない");
  });

  it("shows each commit's short hash, time and line counts", () => {
    const { container } = show();
    const row = container.querySelector(".cm-row") as HTMLElement;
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
    const { container } = show({ commits: [PUSHED, merge] });
    const rows = container.querySelectorAll(".cm-row");
    const labels = Array.from(rows).map(
      (row) => row.querySelector(".cm-merge")?.textContent ?? null,
    );
    expect(labels).toEqual(["マージ", null]);
  });

  it("leaves out a group without commits", () => {
    const { container } = show({ commits: [PUSHED] });
    expect(
      within(container).queryByRole("region", {
        name: "pushしていない",
      }),
    ).toBeNull();
  });

  it("says so when no commit has been made, and shows no branch", () => {
    const { container } = show({ commits: [] });
    expect(
      screen.getByText("この会話ではまだコミットしていません"),
    ).toBeTruthy();
    expect(container.querySelector(".cm-branch")).toBeNull();
  });

  it("opens a commit in the Viewer when its row is clicked", () => {
    const { onOpen } = show();
    fireEvent.click(screen.getByText("Fix the list"));
    expect(onOpen).toHaveBeenCalledWith(LOCAL);
  });

  it("opens a commit from the keyboard through its row's button", () => {
    const { container } = show();
    const row = container.querySelector(".cm-row") as HTMLElement;
    const opener = within(row).getAllByRole("button")[0] as HTMLElement;
    expect(opener.contains(within(row).getByText("Name the list"))).toBe(true);
    expect(opener.getAttribute("title")).toBe("Viewerで開く");
  });

  it("copies a commit's hash from its row without opening it", () => {
    const { container, onCopy, onOpen } = show();
    const row = container.querySelector(".cm-row") as HTMLElement;
    fireEvent.click(
      within(row).getByRole("button", { name: "ハッシュをコピー" }),
    );
    expect(onCopy).toHaveBeenCalledWith(NEWEST);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("links the pull request at the bottom by number and title", () => {
    const { container } = show();
    const link = within(container).getByRole("link");
    expect(link.getAttribute("href")).toBe("https://github.com/o/r/pull/7");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.textContent).toBe("#7Show the list");
  });

  it("shows the pull request's number alone until its title is known", () => {
    const { container } = show({
      commits: [],
      pullRequest: { number: 7, url: "https://github.com/o/r/pull/7" },
    });
    expect(within(container).getByRole("link").textContent).toBe("#7");
  });

  it("shows no pull request when none was created", () => {
    const { container } = show({ commits: [PUSHED] });
    expect(within(container).queryByRole("link")).toBeNull();
  });
});
