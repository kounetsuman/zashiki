import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";

import { type PickedFile, takeOpenedFiles } from "../lib/open-file-dialog.js";

/**
 * Calls `onPicked` with the files macOS hands to the app (`open -a`, Finder's "Open With", the
 * default app), read the same way as a Cmd+O pick (text up to `maxBytes`, media as media). The shell queues them, so files
 * that arrive while the page is still loading are taken once it starts listening. No-op outside Tauri.
 */
export function useOpenedFiles(
  onPicked: (picked: PickedFile[]) => void,
  onFailed: (error: unknown) => void,
  onListenFailed: (error: unknown) => void,
  maxBytes: number,
): void {
  const handlers = useRef({ onPicked, onFailed, onListenFailed, maxBytes });
  handlers.current = { onPicked, onFailed, onListenFailed, maxBytes };

  useEffect(() => {
    if (!isTauri()) return;
    // One take at a time: each reads its files on its own thread, so overlapping takes could
    // finish out of arrival order.
    let takes = Promise.resolve();
    const take = (): void => {
      takes = takes.then(() =>
        takeOpenedFiles(handlers.current.maxBytes)
          .then(
            (picked) => {
              if (picked.length > 0) handlers.current.onPicked(picked);
            },
            (error: unknown) => handlers.current.onFailed(error),
          )
          .catch(() => undefined),
      );
    };
    const subscription = listen("zashiki:files-opened", take).catch(
      (error: unknown) => {
        handlers.current.onListenFailed(error);
        return undefined;
      },
    );
    void subscription.then(take);
    return () => {
      void subscription.then((off) => off?.());
    };
  }, []);
}
