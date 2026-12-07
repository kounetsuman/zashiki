import type { TerminalViewport } from "./terminal-scroll-memory.js";

export function showsPastScreen(viewport: TerminalViewport): boolean {
  return viewport.type === "normal" && viewport.viewportY < viewport.baseY;
}
