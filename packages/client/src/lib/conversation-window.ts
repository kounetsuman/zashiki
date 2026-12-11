import type {
  CockpitTerminalHistoryResponse,
  ConversationItem,
} from "@zashiki/shared";

import { findSeam } from "./conversation-seam.js";

export const CONVERSATION_PAGE_ITEMS = 50;
const SEAM_SEARCH_PAGE_ITEMS = 200;

export type FetchConversationPage = (page: {
  before?: number;
  limit: number;
}) => Promise<CockpitTerminalHistoryResponse>;

/**
 * The part of a conversation loaded so far, `items[0]` being the item numbered `nextBefore` (0 once
 * the first is loaded). `items[from, end)` is shown; `end` is where the terminal takes over.
 */
export interface ConversationWindow {
  items: ConversationItem[];
  nextBefore: number | null;
  from: number;
  end: number;
}

/** An item with where it stands in the whole conversation, counted from the first. */
export interface NumberedItem {
  number: number;
  item: ConversationItem;
}

export function shownItems(window: ConversationWindow): NumberedItem[] {
  const first = window.nextBefore ?? 0;
  return window.items
    .slice(window.from, window.end)
    .map((item, i) => ({ number: first + window.from + i, item }));
}

export function reachesFirstItem(window: ConversationWindow): boolean {
  return window.from === 0 && window.nextBefore === null;
}

/**
 * Loads the conversation older than what the terminal shows, found by `needles` (see `seamNeedles`):
 * everything when there are none or none matches. Null when nothing is older.
 */
export async function openConversation(
  fetchPage: FetchConversationPage,
  needles: readonly string[],
): Promise<ConversationWindow | null> {
  const newest = await fetchPage({ limit: SEAM_SEARCH_PAGE_ITEMS });
  let items = newest.items;
  let nextBefore = newest.nextBefore;
  let seam = findSeam(items, needles);
  // One match alone may be an older message starting the same, so the search goes on for the rest.
  const sure = Math.min(2, needles.length);
  while ((seam?.matched ?? 0) < sure && nextBefore !== null) {
    const older = await fetchPage({
      before: nextBefore,
      limit: SEAM_SEARCH_PAGE_ITEMS,
    });
    items = [...older.items, ...items];
    nextBefore = older.nextBefore;
    seam = findSeam(items, needles);
  }
  const end = seam?.index ?? items.length;
  const window: ConversationWindow = {
    items,
    nextBefore,
    end,
    from: Math.max(0, end - CONVERSATION_PAGE_ITEMS),
  };
  if (window.end > 0) return window;
  if (window.nextBefore === null) return null;
  return olderConversation(window, fetchPage);
}

/** Shows the next older page, loading it when it is not loaded yet. */
export async function olderConversation(
  window: ConversationWindow,
  fetchPage: FetchConversationPage,
): Promise<ConversationWindow> {
  if (window.from > 0)
    return {
      ...window,
      from: Math.max(0, window.from - CONVERSATION_PAGE_ITEMS),
    };
  if (window.nextBefore === null) return window;
  const older = await fetchPage({
    before: window.nextBefore,
    limit: CONVERSATION_PAGE_ITEMS,
  });
  return {
    items: [...older.items, ...window.items],
    nextBefore: older.nextBefore,
    from: 0,
    end: window.end + older.items.length,
  };
}
