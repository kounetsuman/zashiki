// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionInfoToolbar } from "./SessionInfoToolbar.js";
import { SESSION_INFO_TABS } from "./useSessionInfoTab.js";

afterEach(cleanup);

function renderToolbar(
  props: Partial<Parameters<typeof SessionInfoToolbar>[0]> = {},
) {
  const onOpen = vi.fn();
  render(
    <SessionInfoToolbar
      tabs={SESSION_INFO_TABS}
      counts={{ links: 12, images: 0, pastedTexts: 2, commits: 3 }}
      unpushedCommit={false}
      openTab={null}
      onOpen={onOpen}
      {...props}
    />,
  );
  return onOpen;
}

const badge = (tab: string) =>
  screen.queryByTestId(`session-info-badge-${tab}`);

describe("SessionInfoToolbar", () => {
  it("shows one button per tab, in order", () => {
    renderToolbar();
    const toolbar = screen.getByRole("toolbar", { name: "セッションの情報" });
    expect(
      [...toolbar.querySelectorAll("button")].map((b) =>
        b.getAttribute("aria-label"),
      ),
    ).toEqual([
      "リンク",
      "画像",
      "貼り付けたテキスト",
      "コミット",
      "統計",
      "タイムライン",
    ]);
  });

  it("badges a count above zero and nothing else", () => {
    renderToolbar();
    expect(badge("links")?.textContent).toBe("12");
    expect(badge("pastedTexts")?.textContent).toBe("2");
    expect(badge("commits")?.textContent).toBe("3");
    expect(badge("images")).toBeNull();
    expect(badge("stats")).toBeNull();
    expect(badge("timeline")).toBeNull();
  });

  it("marks the commits badge while a commit is not pushed", () => {
    renderToolbar({ unpushedCommit: true });
    expect(badge("commits")?.className).toContain("sit-badge-attention");
    expect(badge("links")?.className).not.toContain("sit-badge-attention");
    cleanup();
    renderToolbar();
    expect(badge("commits")?.className).not.toContain("sit-badge-attention");
  });

  it("opens the tab of the button clicked and marks the open one pressed", () => {
    const onOpen = renderToolbar({ openTab: "commits" });
    fireEvent.click(screen.getByRole("button", { name: "タイムライン" }));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("timeline");
    expect(
      screen
        .getByRole("button", { name: "コミット" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen
        .getByRole("button", { name: "リンク" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("leaves out the buttons of tabs this session cannot show", () => {
    renderToolbar({ tabs: ["links"] });
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });
});
