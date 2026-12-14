// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { HelpCategoryDef, HelpTopic } from "../help/help-model.js";
import { HelpModal } from "./HelpModal.js";

const topics: HelpTopic[] = [
  {
    id: "repos-conf",
    order: 1,
    title: "repos.conf と org の色",
    body: "行末に `#RRGGBB` を書くと org に色が付く。\n\n- 色未指定は白",
  },
  {
    id: "keybindings",
    order: 2,
    title: "キーバインド",
    body: "## セッション\n`Ctrl-N` で新規セッション。",
  },
];

const categories: HelpCategoryDef[] = [
  { id: "config", titleKey: "設定ファイル", topicIds: ["repos-conf"] },
  { id: "general", titleKey: "全般", topicIds: ["keybindings"] },
];

const noop = () => {};

afterEach(cleanup);

describe("HelpModal", () => {
  it("renders a labeled dialog with one tab per category, the first active", () => {
    render(
      <HelpModal topics={topics} categories={categories} onClose={noop} />,
    );
    expect(screen.getByRole("dialog", { name: "ヘルプ" })).toBeTruthy();
    expect(
      screen
        .getByRole("tab", { name: "設定ファイル" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      screen.getByRole("tab", { name: "全般" }).getAttribute("aria-selected"),
    ).toBe("false");
  });

  it("renders the active category's topic body (markdown) and hides other categories", () => {
    render(
      <HelpModal topics={topics} categories={categories} onClose={noop} />,
    );
    expect(screen.getByText("repos.conf と org の色")).toBeTruthy();
    expect(screen.getByText("色未指定は白").closest("li")).not.toBeNull();
    expect(screen.getByText("#RRGGBB").tagName).toBe("CODE");
    expect(screen.queryByText("キーバインド")).toBeNull();
  });

  it("switches the body when another tab is selected", () => {
    render(
      <HelpModal topics={topics} categories={categories} onClose={noop} />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "全般" }));
    expect(screen.getByText("キーバインド")).toBeTruthy();
    expect(screen.getByText(/新規セッション/)).toBeTruthy();
    expect(screen.queryByText("repos.conf と org の色")).toBeNull();
  });

  it("search surfaces cross-category matches regardless of the active tab", () => {
    render(
      <HelpModal topics={topics} categories={categories} onClose={noop} />,
    );
    fireEvent.change(screen.getByLabelText("ヘルプを検索"), {
      target: { value: "ctrl-n" },
    });
    expect(screen.getByText("キーバインド")).toBeTruthy();
    expect(screen.getByText(/新規セッション/)).toBeTruthy();
    expect(screen.queryByText("repos.conf と org の色")).toBeNull();
  });

  it("holds filtering mid-IME-composition and commits on composition end", () => {
    render(
      <HelpModal topics={topics} categories={categories} onClose={noop} />,
    );
    const input = screen.getByLabelText("ヘルプを検索");
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "ki-ba" } });
    expect(screen.getByText("repos.conf と org の色")).toBeTruthy();
    expect(screen.queryByText("キーバインド")).toBeNull();

    fireEvent.compositionEnd(input, { target: { value: "キーバインド" } });
    expect(screen.getByText("キーバインド")).toBeTruthy();
    expect(screen.queryByText("repos.conf と org の色")).toBeNull();
  });

  it("titles the page with the result count while searching, with no tab active", () => {
    render(
      <HelpModal topics={topics} categories={categories} onClose={noop} />,
    );
    fireEvent.change(screen.getByLabelText("ヘルプを検索"), {
      target: { value: "セッション" },
    });
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe(
      "検索結果 1 件",
    );
    expect(
      screen
        .getAllByRole("tab")
        .map((tab) => tab.getAttribute("aria-selected")),
    ).toEqual(["false", "false"]);
  });

  it("names the search results page by its title", () => {
    render(
      <HelpModal topics={topics} categories={categories} onClose={noop} />,
    );
    fireEvent.change(screen.getByLabelText("ヘルプを検索"), {
      target: { value: "セッション" },
    });
    expect(screen.getByRole("region", { name: "検索結果 1 件" })).toBeTruthy();
  });

  it("points only the active tab at its panel, since only that panel is in the page", () => {
    render(
      <HelpModal topics={topics} categories={categories} onClose={noop} />,
    );
    const active = screen.getByRole("tab", { name: "設定ファイル" });
    const controlled = document.getElementById(
      active.getAttribute("aria-controls") ?? "",
    );
    expect(controlled?.getAttribute("role")).toBe("tabpanel");
    expect(
      screen.getByRole("tab", { name: "全般" }).hasAttribute("aria-controls"),
    ).toBe(false);
  });

  it("falls back to the first category when the selected one is no longer listed", () => {
    const { rerender } = render(
      <HelpModal topics={topics} categories={categories} onClose={noop} />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "全般" }));
    rerender(
      <HelpModal
        topics={topics}
        categories={categories.filter((c) => c.id !== "general")}
        onClose={noop}
      />,
    );
    expect(
      screen
        .getByRole("tab", { name: "設定ファイル" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByText("repos.conf と org の色")).toBeTruthy();
  });

  it("shows the empty state when nothing matches the search", () => {
    render(
      <HelpModal topics={topics} categories={categories} onClose={noop} />,
    );
    fireEvent.change(screen.getByLabelText("ヘルプを検索"), {
      target: { value: "存在しない語" },
    });
    expect(screen.getByText("該当するヘルプがありません")).toBeTruthy();
  });

  it("selecting a tab clears an active search", () => {
    render(
      <HelpModal topics={topics} categories={categories} onClose={noop} />,
    );
    fireEvent.change(screen.getByLabelText("ヘルプを検索"), {
      target: { value: "ctrl-n" },
    });
    fireEvent.click(screen.getByRole("tab", { name: "設定ファイル" }));
    expect(
      (screen.getByLabelText("ヘルプを検索") as HTMLInputElement).value,
    ).toBe("");
    expect(screen.getByText("repos.conf と org の色")).toBeTruthy();
  });

  it("titles the page with the selected category", () => {
    render(
      <HelpModal topics={topics} categories={categories} onClose={noop} />,
    );
    expect(
      screen.getByRole("heading", { name: "設定ファイル", level: 3 }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "全般" }));
    expect(
      screen.getByRole("heading", { name: "全般", level: 3 }),
    ).toBeTruthy();
  });

  it("lays out each topic with its title beside the body", () => {
    render(
      <HelpModal topics={topics} categories={categories} onClose={noop} />,
    );
    const topic = screen.getByRole("region", {
      name: "repos.conf と org の色",
    });
    const title = screen.getByRole("heading", {
      name: "repos.conf と org の色",
      level: 4,
    });
    expect(title.parentElement).toBe(topic);
    expect(title.contains(screen.getByText("色未指定は白"))).toBe(false);
    expect(topic.contains(screen.getByText("色未指定は白"))).toBe(true);
  });

  it("slides the active-tab background to the selected category", () => {
    render(
      <HelpModal topics={topics} categories={categories} onClose={noop} />,
    );
    const indicator = document.querySelector<HTMLElement>(
      ".modal-tab-indicator",
    );
    expect(indicator?.style.getPropertyValue("--modal-tab-index")).toBe("0");
    fireEvent.click(screen.getByRole("tab", { name: "全般" }));
    expect(indicator?.style.getPropertyValue("--modal-tab-index")).toBe("1");
  });

  it("keeps the fading-out category page inert until it is removed", () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "matchMedia",
      (query: string) => ({ matches: false, media: query }) as MediaQueryList,
    );
    try {
      render(
        <HelpModal topics={topics} categories={categories} onClose={noop} />,
      );
      const config = document.getElementById("help-panel-config");
      fireEvent.click(screen.getByRole("tab", { name: "全般" }));
      expect(config?.classList.contains("is-leaving")).toBe(true);
      expect(config?.hasAttribute("inert")).toBe(true);

      act(() => vi.advanceTimersByTime(200));
      expect(document.getElementById("help-panel-config")).toBeNull();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("closes on the close button", () => {
    const onClose = vi.fn();
    render(
      <HelpModal topics={topics} categories={categories} onClose={onClose} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("renders with the default bundled topics (content/*.md)", () => {
    render(<HelpModal onClose={noop} />);
    expect(screen.getByRole("dialog", { name: "ヘルプ" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "設定ファイル" })).toBeTruthy();
  });
});
