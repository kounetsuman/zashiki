import type { SessionSearchTerminal } from "@zashiki/shared";
import { useEffect, useState } from "react";

import type { CockpitTerminalsApi } from "../api/cockpit-terminals.js";

export const SESSION_SEARCH_DEBOUNCE_MS = 150;

export interface SessionSearchAnswer {
  query: string;
  /** `null` when the search failed. */
  terminals: SessionSearchTerminal[] | null;
}

/**
 * The last answer to a search for `query`, asked once typing has rested for a moment. While no query
 * is set nothing is asked and the answer is `null`; an answer to an earlier query is kept until the
 * next one arrives.
 */
export function useSessionSearch(
  api: Pick<CockpitTerminalsApi, "search">,
  query: string | null,
): SessionSearchAnswer | null {
  const [answer, setAnswer] = useState<SessionSearchAnswer | null>(null);
  useEffect(() => {
    if (query === null) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.search(query, controller.signal).then(
        (terminals) => {
          if (!controller.signal.aborted) setAnswer({ query, terminals });
        },
        () => {
          if (!controller.signal.aborted) setAnswer({ query, terminals: null });
        },
      );
    }, SESSION_SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, query]);
  return query === null ? null : answer;
}
