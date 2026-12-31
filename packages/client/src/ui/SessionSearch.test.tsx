// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { SessionSearchTerminal } from "@zashiki/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fmtClock } from "../session/session-stats.js";
import { SessionSearch } from "./SessionSearch.js";
import { SESSION_SEARCH_DEBOUNCE_MS } from "./useSessionSearch.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const TERMINALS: SessionSearchTerminal[] = [
  {
    cockpitTerminalId: "t2",
    hits: [
      {
        position: 7,
        event: {
          at: 3_000,
          kind: "command",
          text: "make deploy-web",
          outcome: "ok",
        },
      },
    ],
  },
  {
    cockpitTerminalId: "gone",
    hits: [
      { position: 0, event: { at: 2_500, kind: "prompt", text: "deploy" } },
    ],
  },
  {
    cockpitTerminalId: "t1",
    hits: [
      {
        position: 4,
        event: { at: 2_000, kind: "read", text: "acme-api/deploy.md" },
      },
      {
        position: 0,
        event: { at: 1_000, kind: "prompt", text: "Deploy acme-api" },
      },
    ],
  },
];

const TITLES: Record<string, string> = { t1: "acme-api", t2: "acme-web" };

function renderSearch(
  search: (query: string) => Promise<SessionSearchTerminal[]> = async () =>
    TERMINALS,
) {
  const api = { search: vi.fn(search) };
  const onOpen = vi.fn();
  const onClose = vi.fn();
  render(
    <SessionSearch
      api={api}
      titleOf={(id) => TITLES[id]}
      onOpen={onOpen}
      onClose={onClose}
    />,
  );
  const input = screen.getByRole("textbox", { name: "タイムラインを検索" });
  return { api, onOpen, onClose, input };
}

async function type(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SESSION_SEARCH_DEBOUNCE_MS);
  });
}

const rows = () => [...document.querySelectorAll(".session-search-row")];

const selectedText = () =>
  document.querySelector('.session-search-row[data-selected="true"]')
    ?.textContent;

describe("SessionSearch", () => {
  it("starts with the field focused and nothing listed", () => {
    const { input } = renderSearch();
    expect(document.activeElement).toBe(input);
    expect(rows()).toHaveLength(0);
    expect(screen.queryByText("一致なし")).toBeNull();
  });

  it("searches once typing has rested for a moment, with the query trimmed", async () => {
    const { api, input } = renderSearch();
    fireEvent.change(input, { target: { value: "de" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_SEARCH_DEBOUNCE_MS - 1);
    });
    fireEvent.change(input, { target: { value: " deploy " } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_SEARCH_DEBOUNCE_MS - 1);
    });
    expect(api.search).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(api.search).toHaveBeenCalledTimes(1);
    expect(api.search).toHaveBeenCalledWith("deploy", expect.any(AbortSignal));
  });

  it("does not search for under two characters", async () => {
    const { api, input } = renderSearch();
    await type(input, " d ");
    expect(api.search).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(0);
    expect(screen.queryByText("一致なし")).toBeNull();
  });

  it("lists the hits under each terminal's title in the server's order, with time, kind and the match marked", async () => {
    const { input } = renderSearch();
    await type(input, "deploy");
    const groups = [...document.querySelectorAll(".session-search-group")];
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual([
      "acme-web",
      "acme-api",
    ]);
    const acmeApi = within(screen.getByRole("region", { name: "acme-api" }));
    const [read, prompt] = acmeApi.getAllByRole("button");
    expect(read?.querySelector(".session-search-time")?.textContent).toBe(
      fmtClock(2_000),
    );
    expect(read?.querySelector(".session-search-kind")?.textContent).toBe(
      "読込",
    );
    expect(prompt?.querySelector("mark")?.textContent).toBe("Deploy");
    expect(prompt?.querySelector(".session-search-text")?.textContent).toBe(
      "Deploy acme-api",
    );
  });

  it("moves the selection with the arrow keys and opens the selected hit's row on Enter", async () => {
    const { input, onOpen } = renderSearch();
    await type(input, "deploy");
    expect(selectedText()).toContain("make deploy-web");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(selectedText()).toContain("Deploy acme-api");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(selectedText()).toContain("acme-api/deploy.md");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith("t1", TERMINALS[2]?.hits[0]);
  });

  it("keeps the selection when the titles are given again without a new answer", async () => {
    const api = { search: vi.fn(async () => TERMINALS) };
    const props = { api, onOpen: vi.fn(), onClose: vi.fn() };
    const { rerender } = render(
      <SessionSearch {...props} titleOf={(id) => TITLES[id]} />,
    );
    const input = screen.getByRole("textbox", { name: "タイムラインを検索" });
    await type(input, "deploy");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(selectedText()).toContain("acme-api/deploy.md");
    rerender(<SessionSearch {...props} titleOf={(id) => TITLES[id]} />);
    expect(selectedText()).toContain("acme-api/deploy.md");
    expect(api.search).toHaveBeenCalledTimes(1);
  });

  it("opens a hit's row on click", async () => {
    const { input, onOpen } = renderSearch();
    await type(input, "deploy");
    fireEvent.click(rows()[0] as HTMLElement);
    expect(onOpen).toHaveBeenCalledWith("t2", TERMINALS[0]?.hits[0]);
  });

  it("opens nothing while the hits listed are for an earlier query", async () => {
    const { input, onOpen } = renderSearch((query) =>
      query === "deploy" ? Promise.resolve(TERMINALS) : new Promise(() => {}),
    );
    await type(input, "deploy");
    await type(input, "deploy-web");
    expect(rows()).not.toHaveLength(0);
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(rows()[0] as HTMLElement);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("says so when nothing matches", async () => {
    const { input } = renderSearch(async () => []);
    await type(input, "nothing");
    expect(screen.getByText("一致なし")).toBeTruthy();
  });

  it("says so when the search failed", async () => {
    const { input } = renderSearch(async () => {
      throw new Error("HTTP 503");
    });
    await type(input, "deploy");
    expect(screen.getByText("検索できませんでした")).toBeTruthy();
  });

  it("closes on Escape", () => {
    const { onClose } = renderSearch();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps the app's Cmd shortcuts from firing behind it, but not text editing", () => {
    renderSearch();
    const behind = vi.fn();
    window.addEventListener("keydown", behind);
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    fireEvent.keyDown(window, { key: "v", metaKey: true });
    window.removeEventListener("keydown", behind);
    expect(behind).toHaveBeenCalledTimes(1);
  });
});
