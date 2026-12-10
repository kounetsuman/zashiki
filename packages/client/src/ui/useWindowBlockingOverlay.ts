import { type RefObject, useEffect } from "react";

/**
 * While the overlay is mounted, it holds focus and swallows every keystroke, then hands focus back
 * when it goes away. The app's Cmd shortcuts listen on window (useAppKeyboardShortcuts), which a React
 * onKeyDown cannot reach — the same measured reason QuickOpen shields them with a capture listener.
 * An element that went away while the overlay was up is left alone: focus would have fallen to <body>
 * then anyway, overlay or not.
 */
export function useWindowBlockingOverlay(
  overlayRef: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    const restoreFocusTo = document.activeElement;
    overlayRef.current?.focus();
    const shield = (e: KeyboardEvent): void => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", shield, true);
    return () => {
      window.removeEventListener("keydown", shield, true);
      if (restoreFocusTo instanceof HTMLElement && restoreFocusTo.isConnected) {
        restoreFocusTo.focus();
      }
    };
  }, [overlayRef]);
}
