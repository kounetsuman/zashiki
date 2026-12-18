import type { PastedText } from "@zashiki/shared";
import { useEffect, useState } from "react";

import type { CockpitTerminalsApi } from "../api/cockpit-terminals.js";

export const PASTED_TEXTS_POLL_MS = 5_000;

const NO_PASTED_TEXTS: PastedText[] = [];

/**
 * The texts pasted into the active Cockpit Terminal's Claude Session, fetched when it becomes active
 * and again a poll interval after each fetch settles while it stays so. An answer arriving after the
 * terminal changed is dropped, and a failed poll keeps the last texts shown.
 */
export function usePastedTexts(
  api: Pick<CockpitTerminalsApi, "pastedTexts"> | undefined,
  cockpitTerminalId: string | null,
): PastedText[] {
  const [pastedTexts, setPastedTexts] = useState<{
    cockpitTerminalId: string;
    pastedTexts: PastedText[];
  } | null>(null);

  useEffect(() => {
    if (api === undefined || cockpitTerminalId === null) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const fresh = await api
        .pastedTexts(cockpitTerminalId, controller.signal)
        .catch(() => null);
      if (controller.signal.aborted) return;
      if (fresh !== null)
        setPastedTexts({ cockpitTerminalId, pastedTexts: fresh });
      timer = setTimeout(poll, PASTED_TEXTS_POLL_MS);
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, cockpitTerminalId]);

  return pastedTexts !== null &&
    pastedTexts.cockpitTerminalId === cockpitTerminalId
    ? pastedTexts.pastedTexts
    : NO_PASTED_TEXTS;
}
