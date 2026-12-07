import type { TerminalViewport } from "./terminal-scroll-memory.js";

/**
 * Whether the view is scrolled up from the latest output. A past screen can still show the prompt
 * and a spinner, frozen, so it has to be marked as past to tell it from a live one.
 */
export function showsPastScreen(viewport: TerminalViewport): boolean {
  return viewport.type === "normal" && viewport.viewportY < viewport.baseY;
}
