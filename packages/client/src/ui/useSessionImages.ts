import type { SessionImage } from "@zashiki/shared";
import { useEffect, useState } from "react";

import type { CockpitTerminalsApi } from "../api/cockpit-terminals.js";

export const SESSION_IMAGES_POLL_MS = 5_000;

const NO_IMAGES: SessionImage[] = [];

/**
 * The images of the active Cockpit Terminal's Claude Session, fetched when it becomes active and again
 * a poll interval after each fetch settles while it stays so. An answer arriving after the terminal
 * changed is dropped, and a failed poll keeps the last images shown.
 */
export function useSessionImages(
  api: Pick<CockpitTerminalsApi, "images"> | undefined,
  cockpitTerminalId: string | null,
): SessionImage[] {
  const [images, setImages] = useState<{
    cockpitTerminalId: string;
    images: SessionImage[];
  } | null>(null);

  useEffect(() => {
    if (api === undefined || cockpitTerminalId === null) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const fresh = await api
        .images(cockpitTerminalId, controller.signal)
        .catch(() => null);
      if (controller.signal.aborted) return;
      if (fresh !== null) setImages({ cockpitTerminalId, images: fresh });
      timer = setTimeout(poll, SESSION_IMAGES_POLL_MS);
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, cockpitTerminalId]);

  return images !== null && images.cockpitTerminalId === cockpitTerminalId
    ? images.images
    : NO_IMAGES;
}
