import type { TerminalViewport } from "./terminal-scroll-memory.js";

export function hasHistoryAbove(viewport: TerminalViewport): boolean {
  return viewport.type === "normal" && viewport.viewportY > 0;
}

export function showsPastScreen(viewport: TerminalViewport): boolean {
  return viewport.type === "normal" && viewport.viewportY < viewport.baseY;
}

/** Scrolled all the way up, with newer output below. */
export function scrolledToTop(viewport: TerminalViewport): boolean {
  return showsPastScreen(viewport) && !hasHistoryAbove(viewport);
}

/** A wheel turned up over a view already at the top of its history: the reader wants what came before. */
export function wheelsPastTop(
  wheel: Pick<WheelEvent, "deltaY">,
  viewport: TerminalViewport,
): boolean {
  return (
    wheel.deltaY < 0 && viewport.type === "normal" && viewport.viewportY === 0
  );
}
