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
    return webgl;
  } catch {
    return null;
  }
}
