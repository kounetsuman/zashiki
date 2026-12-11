import { useCallback, useEffect, useRef, useState } from "react";

/** How long after a replay ends its terminal has been drawn and uncovered for sure. */
export const DRAWN_AFTER_REPLAY_MS = 1000;

/** The Cockpit Terminal the main terminal last replayed the history of, once it is on screen. */
export function useDrawnTerminal(getHeld: (() => string | null) | undefined): {
  drawnId: string | null;
  noteReplayed(): void;
} {
  const [drawnId, setDrawnId] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = useCallback((): void => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
  }, []);
  const noteReplayed = useCallback((): void => {
    const held = getHeld?.() ?? null;
    stop();
    timerRef.current = setTimeout(
      () => setDrawnId(held),
      DRAWN_AFTER_REPLAY_MS,
    );
  }, [getHeld, stop]);
  useEffect(() => stop, [stop]);
  return { drawnId, noteReplayed };
}
