import { WebglAddon } from "@xterm/addon-webgl";
import type { Terminal } from "@xterm/xterm";

import { TERMINAL_FONT_FAMILY } from "./terminal-options.js";

const webglTerminals = new Set<Terminal>();
let contextRestores = 0;

/**
 * Loads the WebGL renderer into `term`. On context loss it disposes itself, which returns `term` to
 * xterm's DOM renderer, and `onContextLoss` runs. Null when WebGL is unavailable.
 */
export function loadWebglRenderer(
  term: Terminal,
  onContextLoss: () => void,
): WebglAddon | null {
  try {
    const webgl = new WebglAddon();
    webgl.onContextLoss(() => {
      webgl.dispose();
      onContextLoss();
    });
    followContextRestores(term);
    term.loadAddon(webgl);
    for (const canvas of term.element?.querySelectorAll("canvas") ?? [])
      canvas.addEventListener("webglcontextrestored", replaceGlyphAtlas);
    return webgl;
  } catch {
    return null;
  }
}

function followContextRestores(term: Terminal): void {
  moveToCurrentAtlas(term);
  if (webglTerminals.has(term)) return;
  webglTerminals.add(term);
  term.loadAddon({
    activate: () => undefined,
    dispose: () => webglTerminals.delete(term),
  });
}

/**
 * WebKit restarting its GPU process restores every WebGL context but leaves the glyph atlas empty,
 * and xterm replaces only an atlas that a single terminal uses.
 */
function replaceGlyphAtlas(): void {
  contextRestores++;
  for (const term of webglTerminals) moveToCurrentAtlas(term);
}

/** xterm keeps an atlas per font name, so a name no font has moves the terminal to a new atlas. */
function moveToCurrentAtlas(term: Terminal): void {
  if (contextRestores === 0) return;
  term.options.fontFamily = `${TERMINAL_FONT_FAMILY}, zashiki-atlas-${contextRestores}`;
}
