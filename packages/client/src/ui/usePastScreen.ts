import type { Terminal } from "@xterm/xterm";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  hasHistoryAbove,
  showsPastScreen,
  showsTop,
} from "../lib/past-screen.js";
import { wheelDeltaToLines } from "../lib/terminal-wheel.js";
import { scrollInstantly } from "./useXtermTerminal.js";

export interface PastScreenWiring {
  /** `onJumpToLatest` lets go of anything that would move the view back up after a jump. */
  attach(term: Terminal, onJumpToLatest?: () => void): () => void;
}

/** Re-read on every scroll, write, resize, and entry into or exit from a full-screen program. */
export function usePastScreen(): {
  past: boolean;
  historyAbove: boolean;
  topInView: boolean;
  jumpToLatest(): void;
  scrollByWheel(event: Pick<WheelEvent, "deltaY" | "deltaMode">): void;
  wiring: PastScreenWiring;
} {
  const [past, setPast] = useState(false);
  const [historyAbove, setHistoryAbove] = useState(false);
  const [topInView, setTopInView] = useState(false);
  const termRef = useRef<Terminal | null>(null);
  const onJumpRef = useRef<(() => void) | undefined>(undefined);

  const attach = useCallback(
    (term: Terminal, onJumpToLatest?: () => void): (() => void) => {
      termRef.current = term;
      onJumpRef.current = onJumpToLatest;
      const update = (): void => {
        setPast(showsPastScreen(term.buffer.active));
        setHistoryAbove(hasHistoryAbove(term.buffer.active));
        setTopInView(showsTop(term.buffer.active));
      };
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
        setHistoryAbove(false);
        setTopInView(false);
      };
    },
    [],
  );

  const jumpToLatest = useCallback((): void => {
    const term = termRef.current;
    if (!term) return;
    onJumpRef.current?.();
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
  return { past, historyAbove, topInView, jumpToLatest, scrollByWheel, wiring };
}
