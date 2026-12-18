import type { SessionCommitsResponse } from "@zashiki/shared";
import { useEffect, useState } from "react";

import type { CockpitTerminalsApi } from "../api/cockpit-terminals.js";

export const SESSION_COMMITS_POLL_MS = 5_000;

const NO_COMMITS: SessionCommitsResponse = { commits: [] };

/**
 * The commits and pull request of the active Cockpit Terminal's Claude Session, fetched when it
 * becomes active or `details` changes, and again a poll interval after each fetch settles while it
 * stays so. An answer arriving after the terminal changed is dropped, and a failed poll keeps the
 * last answer shown.
 */
export function useSessionCommits(
  api: Pick<CockpitTerminalsApi, "commits"> | undefined,
  cockpitTerminalId: string | null,
  details = false,
): SessionCommitsResponse {
  const [commits, setCommits] = useState<{
    cockpitTerminalId: string;
    response: SessionCommitsResponse;
  } | null>(null);

  useEffect(() => {
    if (api === undefined || cockpitTerminalId === null) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const fresh = await api
        .commits(cockpitTerminalId, controller.signal, { details })
        .catch(() => null);
      if (controller.signal.aborted) return;
      if (fresh !== null) setCommits({ cockpitTerminalId, response: fresh });
      timer = setTimeout(poll, SESSION_COMMITS_POLL_MS);
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, cockpitTerminalId, details]);

  return commits !== null && commits.cockpitTerminalId === cockpitTerminalId
    ? commits.response
    : NO_COMMITS;
}
