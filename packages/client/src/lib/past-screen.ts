import type { TerminalViewport } from "./terminal-scroll-memory.js";

export function hasHistoryAbove(viewport: TerminalViewport): boolean {
  return viewport.type === "normal" && viewport.viewportY > 0;
}

export function showsPastScreen(viewport: TerminalViewport): boolean {
  return viewport.type === "normal" && viewport.viewportY < viewport.baseY;
}
