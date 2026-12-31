import type { SessionEvent } from "@zashiki/shared";
import { useEffect, useMemo, useState } from "react";

import type { CockpitTerminalsApi } from "../api/cockpit-terminals.js";

export const SESSION_STATS_POLL_MS = 5_000;

/** Fetches the events `key` names, e.g. a Cockpit Terminal's or one subagent's. */
export type EventsLoader = (
  key: string,
  signal: AbortSignal,
) => Promise<SessionEvent[]>;

/**
 * The events of a Cockpit Terminal's Claude Session while `cockpitTerminalId` is set, fetched at once
 * and again a poll interval after each fetch settles. `null` until the first answer for that terminal
 * arrives; an answer arriving after the terminal changed is dropped, a failed poll keeps the last
 * events shown, and an unchanged answer keeps the same array so nothing re-renders.
 */
export function useSessionStats(
  api: Pick<CockpitTerminalsApi, "stats"> | undefined,
  cockpitTerminalId: string | null,
): SessionEvent[] | null {
  const load = useMemo<EventsLoader | undefined>(
    () =>
      api === undefined ? undefined : (id, signal) => api.stats(id, signal),
    [api],
  );
  return usePolledEvents(load, cockpitTerminalId).events;
}

export interface PolledEvents {
  /** `null` until the first answer arrives. */
  events: SessionEvent[] | null;
  /** Whether the fetches have failed with no answer having arrived yet. */
  failed: boolean;
}

/** The steps of one subagent while `agentId` is set, polled like `useSessionStats`. */
export function useSubagentSteps(
  load: EventsLoader | undefined,
  agentId: string | null,
): PolledEvents {
  return usePolledEvents(load, agentId);
}

function usePolledEvents(
  load: EventsLoader | undefined,
  key: string | null,
): PolledEvents {
  const [polled, setPolled] = useState<{
    key: string;
    events: SessionEvent[];
    signature: string;
  } | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);

  useEffect(() => {
    if (load === undefined || key === null) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const fresh = await load(key, controller.signal).catch(() => null);
      if (controller.signal.aborted) return;
      if (fresh === null) {
        setFailedKey(key);
      } else {
        const signature = JSON.stringify(fresh);
        setPolled((prev) =>
          prev?.key === key && prev.signature === signature
            ? prev
            : { key, events: fresh, signature },
        );
      }
      timer = setTimeout(poll, SESSION_STATS_POLL_MS);
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [load, key]);

  const events = polled !== null && polled.key === key ? polled.events : null;
  return {
    events,
    failed: events === null && key !== null && failedKey === key,
  };
}
