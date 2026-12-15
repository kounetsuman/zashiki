const CHANNEL = "zk.window-focus";

interface WindowFocusMessage {
  windowId: string;
  focused: boolean;
}

function openChannel(): BroadcastChannel | null {
  return typeof BroadcastChannel === "undefined"
    ? null
    : new BroadcastChannel(CHANNEL);
}

/** Tells the main window whenever this pop-out window gains or loses focus. Returns the stop function. */
export function announceWindowFocus(windowId: string): () => void {
  const channel = openChannel();
  const announce = (focused: boolean): void =>
    channel?.postMessage({ windowId, focused } satisfies WindowFocusMessage);
  const onFocus = (): void => announce(true);
  const onBlur = (): void => announce(false);
  window.addEventListener("focus", onFocus);
  window.addEventListener("blur", onBlur);
  window.addEventListener("pagehide", onBlur);
  if (document.hasFocus()) onFocus();
  return () => {
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("pagehide", onBlur);
    onBlur();
    channel?.close();
  };
}

export interface Foreground {
  /** Whether the main window or one of its pop-outs has focus. */
  isForeground(): boolean;
  /** Calls back each time one of the windows gains focus. Returns the stop function. */
  watch(onFocus: () => void): () => void;
}

/** The main window's view of whether the app is in front; focus in a pop-out counts too. */
export function createForeground(): Foreground {
  const focusedPopOuts = new Set<string>();
  return {
    isForeground: () => document.hasFocus() || focusedPopOuts.size > 0,
    watch: (onFocus) => {
      const channel = openChannel();
      const onMainFocus = (): void => {
        focusedPopOuts.clear();
        onFocus();
      };
      if (channel !== null) {
        channel.onmessage = (ev: MessageEvent<WindowFocusMessage>) => {
          if (!ev.data.focused) {
            focusedPopOuts.delete(ev.data.windowId);
            return;
          }
          focusedPopOuts.add(ev.data.windowId);
          onFocus();
        };
      }
      window.addEventListener("focus", onMainFocus);
      return () => {
        window.removeEventListener("focus", onMainFocus);
        channel?.close();
        focusedPopOuts.clear();
      };
    },
  };
}
