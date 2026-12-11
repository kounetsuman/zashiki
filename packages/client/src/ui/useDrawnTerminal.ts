import { useCallback, useEffect, useRef, useState } from "react";

/** How long after a replay ends its terminal has been drawn and uncovered for sure. */
export const DRAWN_AFTER_REPLAY_MS = 1000;

/** `held`, the Cockpit Terminal the main terminal is on, once its replayed history is on screen. */
export function useDrawnTerminal(held: string | null): {
  drawnId: string | null;
  noteReplayed(): void;
} {
  const [drawnId, setDrawnId] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noteReplayed = useCallback((): void => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(
      () => setDrawnId(held),
      DRAWN_AFTER_REPLAY_MS,
    );
  }, [held]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: leaving the terminal is what undoes its being drawn.
  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      setDrawnId(null);
    },
    [held],
  );
  return { drawnId, noteReplayed };
}
