// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { SessionLink } from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionLinksSection } from "./SessionLinksSection.js";

afterEach(cleanup);

const PR_12: SessionLink = {
  url: "https://github.com/o/r/pull/12",
  tab: "conversation",
  kind: "pr",
  source: "user",
  github: { owner: "o", repo: "r", number: 12 },
};

const LINKS: SessionLink[] = [
  PR_12,
  {
    url: "https://github.com/o/r/issues/3",
    tab: "conversation",
    kind: "issue",
    source: "assistant",
    github: { owner: "o", repo: "r", number: 3 },
  },
  {
    url: "https://docs.example.com/guide",
    tab: "conversation",
    kind: "other",
    source: "assistant",
  },
  {
    url: "https://www.rust-lang.org/",
    tab: "ai_referenced",
    kind: "other",
    source: "WebSearch",
    title: "Rust Lang",
  },
];

function show(links: SessionLink[] = LINKS, onCopy = vi.fn()) {
  const { container } = render(
    <SessionLinksSection links={links} onCopy={onCopy} />,
  );
  return { container, onCopy };
}

describe("SessionLinksSection", () => {
  it("opens on the conversation tab with links grouped PR, Issue, Other", () => {
    const { container: section } = show();
    expect(
      screen
        .getByRole("tab", { name: /会話に出たもの/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    const groups = within(section)
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(groups).toEqual(["Pull Request1", "Issue1", "その他1"]);
    expect(within(section).getByText("o/r #12")).toBeTruthy();
    expect(within(section).getAllByText("github.com/o/r")).toHaveLength(2);
    expect(within(section).getByText("docs.example.com/guide")).toBeTruthy();
    expect(within(section).getByText("あなた")).toBeTruthy();
    expect(within(section).getAllByText("Claude")).toHaveLength(2);
  });

  it("switches to the AI tab, showing the tool name and a known title", () => {
    const { container: section } = show();
    fireEvent.click(screen.getByRole("tab", { name: /AI が参照したもの/ }));
    expect(within(section).getByText("Rust Lang")).toBeTruthy();
    expect(within(section).getByText("WebSearch")).toBeTruthy();
    expect(within(section).queryByText("o/r #12")).toBeNull();
  });

  it("filters by kind and offers chips only for kinds that have links", () => {
    const { container: section } = show();
    const chips = [...section.querySelectorAll("button[aria-pressed]")].map(
      (b) => [b.textContent, b.getAttribute("aria-pressed")],
    );
    expect(chips).toEqual([
      ["すべて3", "true"],
      ["PR1", "false"],
      ["Issue1", "false"],
      ["その他1", "false"],
    ]);

    fireEvent.click(screen.getByRole("button", { name: /^Issue/ }));
    expect(within(section).getByText("o/r #3")).toBeTruthy();
    expect(within(section).queryByText("o/r #12")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: /AI が参照したもの/ }));
    expect(screen.queryByRole("button", { name: /^PR/ })).toBeNull();
  });

  it("lists the pages the AI could not read with the tool and the reason", () => {
    const { container: section } = show([
      ...LINKS,
      {
        url: "https://blocked.example/",
        tab: "failed",
        kind: "other",
        source: "WebFetch",
        deniedBy: "hook",
      },
      {
        url: "https://down.example/",
        tab: "failed",
        kind: "other",
        source: "mcp__playwright__browser_navigate",
      },
    ]);
    const failedTab = screen.getByRole("tab", { name: /失敗したもの/ });
    expect(failedTab.textContent).toBe("失敗したもの2");
    fireEvent.click(failedTab);
    expect(
      within(section).getByText("WebFetch · フックがブロック"),
    ).toBeTruthy();
    expect(
      within(section).getByText("mcp__playwright__browser_navigate · 失敗"),
    ).toBeTruthy();
    expect(within(section).queryByText("Rust Lang")).toBeNull();
  });

  it("says no page failed when the failed tab is empty", () => {
    show();
    fireEvent.click(screen.getByRole("tab", { name: /失敗したもの/ }));
    expect(
      screen.getByText("アクセスできなかったリンクはありません"),
    ).toBeTruthy();
  });

  it("says so when the tab has no links", () => {
    show(LINKS.filter((l) => l.tab === "conversation"));
    fireEvent.click(screen.getByRole("tab", { name: /AI が参照したもの/ }));
    expect(
      screen.getByText("この会話にはまだリンクが出ていません"),
    ).toBeTruthy();
  });

  it("opens a row in the browser and copies its URL", () => {
    const { container: section, onCopy } = show();
    const row = within(section)
      .getByText("o/r #12")
      .closest("li") as HTMLElement;
    const opens = within(row).getAllByRole("link");
    expect(opens.map((a) => a.getAttribute("href"))).toEqual([
      "https://github.com/o/r/pull/12",
      "https://github.com/o/r/pull/12",
    ]);
    expect(opens.every((a) => a.getAttribute("target") === "_blank")).toBe(
      true,
    );
    fireEvent.click(
      within(row).getByRole("button", { name: "リンクをコピー" }),
    );
    expect(onCopy).toHaveBeenCalledWith("https://github.com/o/r/pull/12");
  });

  it("shows a GitHub link's real title and labels its icon with the state", () => {
    const { container: section } = show([
      {
        ...PR_12,
        github: {
          owner: "o",
          repo: "r",
          number: 12,
          title: "Add links",
          state: "merged",
        },
      },
    ]);
    const row = within(section)
      .getByText("Add links")
      .closest("li") as HTMLElement;
    expect(within(row).getByText("o/r #12")).toBeTruthy();
    const icon = within(row).getByRole("img", { name: "マージ済み" });
    expect(icon.style.color).toBe("");
  });

  it("leaves the icon unlabelled and neutral while the state is unknown", () => {
    const { container: section } = show([PR_12]);
    expect(within(section).queryByRole("img")).toBeNull();
    const icon = section.querySelector("svg.sl-row-icon") as SVGElement;
    expect(icon.getAttribute("style")).toBeNull();
  });

  const FAVICON_LINK: SessionLink = {
    url: "https://docs.example.com/guide",
    tab: "conversation",
    kind: "other",
    source: "assistant",
    pageTitle: "The Guide",
    faviconOrigin: "https://docs.example.com",
  };

  const faviconUrl = (origin: string) => `/favicon?origin=${origin}`;

  function showWithFavicons(links: SessionLink[]) {
    const { container } = render(
      <SessionLinksSection
        links={links}
        faviconUrl={faviconUrl}
        onCopy={vi.fn()}
      />,
    );
    return container;
  }

  it("shows another site's page title and its favicon", () => {
    const section = showWithFavicons([FAVICON_LINK]);
    const row = within(section)
      .getByText("The Guide")
      .closest("li") as HTMLElement;
    const img = row.querySelector("img.sl-row-icon") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe(
      "/favicon?origin=https://docs.example.com",
    );
    expect(img.width).toBe(16);
    expect(img.alt).toBe("");
    expect(within(row).queryByText("public")).toBeNull();
  });

  it("falls back to the generic icon when the favicon fails to load", () => {
    const section = showWithFavicons([FAVICON_LINK]);
    fireEvent.error(section.querySelector("img.sl-row-icon") as HTMLElement);
    expect(section.querySelector("img")).toBeNull();
    expect(within(section).getByText("public")).toBeTruthy();
  });

  it("shows the generic icon while no favicon is offered", () => {
    const section = showWithFavicons([
      { ...FAVICON_LINK, faviconOrigin: undefined },
    ]);
    expect(section.querySelector("img")).toBeNull();
    expect(within(section).getByText("public")).toBeTruthy();
  });

  it("tries a failed favicon again when a later poll or a new origin brings it", () => {
    const { container: section, rerender } = render(
      <SessionLinksSection
        links={[FAVICON_LINK]}
        faviconUrl={faviconUrl}
        onCopy={vi.fn()}
      />,
    );
    fireEvent.error(section.querySelector("img.sl-row-icon") as HTMLElement);
    expect(section.querySelector("img")).toBeNull();

    rerender(
      <SessionLinksSection
        links={[{ ...FAVICON_LINK }]}
        faviconUrl={faviconUrl}
        onCopy={vi.fn()}
      />,
    );
    expect(section.querySelector("img")).not.toBeNull();

    fireEvent.error(section.querySelector("img.sl-row-icon") as HTMLElement);
    rerender(
      <SessionLinksSection
        links={[{ ...FAVICON_LINK, faviconOrigin: "https://example.net" }]}
        faviconUrl={faviconUrl}
        onCopy={vi.fn()}
      />,
    );
    expect(
      (
        section.querySelector("img.sl-row-icon") as HTMLImageElement
      ).getAttribute("src"),
    ).toBe("/favicon?origin=https://example.net");
  });
});
