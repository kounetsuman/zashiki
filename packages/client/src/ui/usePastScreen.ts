import type { Terminal } from "@xterm/xterm";
import { useCallback, useMemo, useRef, useState } from "react";
import { showsPastScreen } from "../lib/past-screen.js";

export interface PastScreenWiring {
  attach(term: Terminal): () => void;
}

/**
 * Tracks whether the terminal shows a screen scrolled up from the latest output, re-read whenever
 * the view scrolls, output is written, or a full-screen program enters or leaves.
 */
export function usePastScreen(): {
  past: boolean;
  jumpToLatest(): void;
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
    term.scrollToBottom();
    term.focus();
  }, []);

  const wiring = useMemo(() => ({ attach }), [attach]);
  return { past, jumpToLatest, wiring };
}
