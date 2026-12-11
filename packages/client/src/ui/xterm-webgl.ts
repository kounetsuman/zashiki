import { WebglAddon } from "@xterm/addon-webgl";
import type { Terminal } from "@xterm/xterm";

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
    term.loadAddon(webgl);
    redrawGlyphsOnContextRestore(term, webgl);
    return webgl;
  } catch {
    return null;
  }
}

/**
 * A restart of WebKit's GPU process empties the glyph atlas, and xterm keeps using an emptied atlas
 * that two terminals share. xterm's own restore handler is registered first, so it has run by then.
 */
function redrawGlyphsOnContextRestore(term: Terminal, webgl: WebglAddon): void {
  for (const canvas of term.element?.querySelectorAll("canvas") ?? []) {
    canvas.addEventListener("webglcontextrestored", () =>
      webgl.clearTextureAtlas(),
    );
  }
}
