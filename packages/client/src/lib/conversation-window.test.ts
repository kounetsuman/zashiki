import type { ConversationItem } from "@zashiki/shared";
import { describe, expect, it, vi } from "vitest";

import {
  CONVERSATION_PAGE_ITEMS,
  type ConversationWindow,
  type FetchConversationPage,
  olderConversation,
  openConversation,
  reachesFirstItem,
  shownItems,
} from "./conversation-window.js";

function serving(count: number): {
  items: ConversationItem[];
  fetchPage: ReturnType<typeof vi.fn<FetchConversationPage>>;
} {
  const items: ConversationItem[] = Array.from({ length: count }, (_, i) => ({
    kind: "prompt",
    text: `question ${i}.`,
  }));
  const fetchPage = vi.fn<FetchConversationPage>(async ({ before, limit }) => {
    const end = Math.min(before ?? items.length, items.length);
    const start = Math.max(0, end - limit);
    return {
      items: items.slice(start, end),
      nextBefore: start > 0 ? start : null,
    };
  });
  return { items, fetchPage };
}

const texts = (window: ConversationWindow) =>
  shownItems(window).map((i) => i.item.text);

describe("openConversation", () => {
  it("shows the newest page older than the message the terminal starts with", async () => {
    const { fetchPage } = serving(120);
    const window = await openConversation(fetchPage, ["question100."]);
    expect(window).not.toBeNull();
    const shown = texts(window as ConversationWindow);
    expect(shown).toHaveLength(CONVERSATION_PAGE_ITEMS);
    expect(shown.at(-1)).toBe("question 99.");
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it("loads older pages until the message is found", async () => {
    const { fetchPage } = serving(500);
    const window = (await openConversation(fetchPage, [
      "question10.",
    ])) as ConversationWindow;
    expect(texts(window).at(-1)).toBe("question 9.");
    expect(reachesFirstItem(window)).toBe(true);
  });

  it("shows everything up to the newest when the terminal has no banner or nothing matches", async () => {
    for (const needles of [[], ["notthere."]]) {
      const { fetchPage } = serving(60);
      const window = (await openConversation(
        fetchPage,
        needles,
      )) as ConversationWindow;
      expect(texts(window).at(-1)).toBe("question 59.");
    }
  });

  it("is null when an exchange the terminal starts with went the same again later", async () => {
    const items: ConversationItem[] = Array.from({ length: 500 }, (_, i) => ({
      kind: "prompt",
      text: `question ${i % 400 < 2 ? i % 400 : i}.`,
    }));
    const fetchPage: FetchConversationPage = async ({ before, limit }) => {
      const end = before ?? items.length;
      const start = Math.max(0, end - limit);
      return {
        items: items.slice(start, end),
        nextBefore: start > 0 ? start : null,
      };
    };
    expect(
      await openConversation(fetchPage, [
        "question0.",
        "question1.",
        "question2.",
      ]),
    ).toBeNull();
  });

  it("is null when the terminal already starts at the first prompt", async () => {
    const { fetchPage } = serving(30);
    expect(await openConversation(fetchPage, ["question0."])).toBeNull();
    expect(await openConversation(serving(0).fetchPage, [])).toBeNull();
  });
});

describe("olderConversation", () => {
  it("prepends older pages of fifty until the first prompt, keeping the seam", async () => {
    const { fetchPage } = serving(400);
    let window = (await openConversation(fetchPage, [
      "question300.",
    ])) as ConversationWindow;
    const pages: string[][] = [texts(window)];
    while (!reachesFirstItem(window)) {
      window = await olderConversation(window, fetchPage);
      pages.push(texts(window));
    }
    expect(pages[0]?.[0]).toBe("question 250.");
    expect(pages[1]?.[0]).toBe("question 200.");
    expect(pages.at(-1)?.[0]).toBe("question 0.");
    expect(pages.at(-1)?.at(-1)).toBe("question 299.");
    expect(pages.at(-1)).toHaveLength(300);
    expect(shownItems(window).map((i) => i.number)).toEqual(
      Array.from({ length: 300 }, (_, i) => i),
    );
    const calls = fetchPage.mock.calls.map(([page]) => page.limit);
    expect(calls.slice(1)).toEqual(
      calls.slice(1).map(() => CONVERSATION_PAGE_ITEMS),
    );
    expect(calls.length).toBeGreaterThan(1);
  });

  it("does nothing more once the first prompt is shown", async () => {
    const { fetchPage } = serving(10);
    const window = (await openConversation(
      fetchPage,
      [],
    )) as ConversationWindow;
    expect(await olderConversation(window, fetchPage)).toBe(window);
  });
});
