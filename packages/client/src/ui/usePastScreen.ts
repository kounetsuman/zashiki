import type { Terminal } from "@xterm/xterm";
import { useCallback, useMemo, useRef, useState } from "react";
import { showsPastScreen } from "../lib/past-screen.js";
import { wheelDeltaToLines } from "../lib/terminal-wheel.js";
import { scrollInstantly } from "./useXtermTerminal.js";

export interface PastScreenWiring {
  attach(term: Terminal): () => void;
}

/** Re-read on every scroll, write, resize, and entry into or exit from a full-screen program. */
export function usePastScreen(): {
  past: boolean;
  jumpToLatest(): void;
  scrollByWheel(event: Pick<WheelEvent, "deltaY" | "deltaMode">): void;
  wiring: PastScreenWiring;
} {
  const [past, setPast] = useState(false);
  const termRef = useRef<Terminal | null>(null);

  const attach = useCallback((term: Terminal): (() => void) => {
    termRef.current = term;
    const update = (): void => setPast(showsPastScreen(term.buffer.active));
    update();
    const subscriptions = [
      term.onScroll(update),
      term.onWriteParsed(update),
      term.onResize(update),
      term.buffer.onBufferChange(update),
    ];
    return () => {
      for (const s of subscriptions) s.dispose();
      if (termRef.current === term) termRef.current = null;
      setPast(false);
    };
  }, []);

  const jumpToLatest = useCallback((): void => {
    const term = termRef.current;
    if (!term) return;
    scrollInstantly(term, () => term.scrollToBottom());
    term.focus();
  }, []);

  const scrollByWheel = useCallback(
    (event: Pick<WheelEvent, "deltaY" | "deltaMode">): void => {
      const term = termRef.current;
      if (!term) return;
      const el = term.element;
      const cellHeightPx =
        el && term.rows > 0 ? el.clientHeight / term.rows : 0;
      const lines = wheelDeltaToLines(event, cellHeightPx, term.rows);
      if (lines !== 0) term.scrollLines(lines);
    },
    [],
  );

  const wiring = useMemo(() => ({ attach }), [attach]);
  return { past, jumpToLatest, scrollByWheel, wiring };
}
