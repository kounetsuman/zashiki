const CHANNEL = "zk.window-focus";

interface WindowFocusMessage {
  cockpitTerminalId: string;
  focused: boolean;
}

function openChannel(): BroadcastChannel | null {
  return typeof BroadcastChannel === "undefined"
    ? null
    : new BroadcastChannel(CHANNEL);
}

/** Tells the main window whenever this pop-out window gains or loses focus. Returns the stop function. */
export function announceWindowFocus(cockpitTerminalId: string): () => void {
  const channel = openChannel();
  const announce = (focused: boolean): void =>
    channel?.postMessage({
      cockpitTerminalId,
      focused,
    } satisfies WindowFocusMessage);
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

export interface ViewedTerminals {
  /** The terminals on a focused window: the main window's selected one, or a pop-out's own. */
  ids(selectedInMain: string | null): string[];
  /** Calls back each time one of the windows gains focus. Returns the stop function. */
  watch(onFocus: () => void): () => void;
}

/** The main window's view of which Cockpit Terminals the user is looking at, pop-outs included. */
export function createViewedTerminals(): ViewedTerminals {
  const focusedPopOuts = new Set<string>();
  return {
    ids: (selectedInMain) =>
      document.hasFocus()
        ? selectedInMain === null
          ? []
          : [selectedInMain]
        : [...focusedPopOuts],
    watch: (onFocus) => {
      const channel = openChannel();
      const onMainFocus = (): void => {
        focusedPopOuts.clear();
        onFocus();
      };
      if (channel !== null) {
        channel.onmessage = (ev: MessageEvent<WindowFocusMessage>) => {
          if (!ev.data.focused) {
            focusedPopOuts.delete(ev.data.cockpitTerminalId);
            return;
          }
          focusedPopOuts.add(ev.data.cockpitTerminalId);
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
