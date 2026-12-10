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
  { inertSiblings = false }: { inertSiblings?: boolean } = {},
): void {
  useEffect(() => {
    const restoreFocusTo = document.activeElement;
    const overlay = overlayRef.current;
    overlay?.focus();
    // After the focus moves: an element turned inert while focused drops focus before it is recorded.
    const madeInert = inertSiblings ? inertTheRestOf(overlay) : [];
    const shield = (e: KeyboardEvent): void => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", shield, true);
    return () => {
      window.removeEventListener("keydown", shield, true);
      for (const el of madeInert) el.removeAttribute("inert");
      if (restoreFocusTo instanceof HTMLElement && restoreFocusTo.isConnected) {
        restoreFocusTo.focus();
      }
    };
  }, [overlayRef, inertSiblings]);
}

function inertTheRestOf(overlay: HTMLElement | null): Element[] {
  const siblings = Array.from(overlay?.parentElement?.children ?? []);
  const targets = siblings.filter(
    (el) => el !== overlay && !el.hasAttribute("inert"),
  );
  for (const el of targets) el.setAttribute("inert", "");
  return targets;
}
