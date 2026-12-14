const TERMINAL_INPUT_CLASS = "xterm-helper-textarea";
const MAX_RETURNS_PER_WINDOW = 5;
const RETURN_WINDOW_MS = 2000;

function isShown(el: Element): boolean {
  if (el.closest("[hidden]") !== null) return false;
  return typeof el.checkVisibility === "function"
    ? el.checkVisibility({ visibilityProperty: true })
    : true;
}

/**
 * WebKit sometimes drops focus from a terminal input that is still shown while the terminal redraws,
 * with no script calling blur, leaving typing dead until a click. Returns focus to that input when
 * it went to nothing on its own: no pointer pressed, the window still focused.
 */
export function keepTerminalFocus(
  doc: Document,
  win: Window,
  now: () => number = () => Date.now(),
): { detach(): void } {
  let pointerPressed = false;
  let pending: ReturnType<typeof setTimeout> | null = null;
  let returns: number[] = [];

  const cancel = (): void => {
    if (pending !== null) clearTimeout(pending);
    pending = null;
  };
  const onPointerDown = (): void => {
    pointerPressed = true;
    cancel();
  };
  const onPointerUp = (): void => {
    pointerPressed = false;
  };
  const onFocusOut = (e: FocusEvent): void => {
    const input = e.target;
    if (!(input instanceof HTMLElement)) return;
    if (!input.classList.contains(TERMINAL_INPUT_CLASS)) return;
    if (e.relatedTarget !== null || pointerPressed) return;
    cancel();
    pending = setTimeout(() => {
      pending = null;
      const active = doc.activeElement;
      if (active !== null && active !== doc.body) return;
      if (!doc.hasFocus() || !input.isConnected || !isShown(input)) return;
      const t = now();
      returns = returns.filter((r) => t - r < RETURN_WINDOW_MS);
      if (returns.length >= MAX_RETURNS_PER_WINDOW) return;
      returns.push(t);
      input.focus();
    }, 0);
  };

  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("pointerup", onPointerUp, true);
  doc.addEventListener("pointercancel", onPointerUp, true);
  doc.addEventListener("focusout", onFocusOut, true);
  win.addEventListener("blur", cancel);
  return {
    detach() {
      cancel();
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("pointerup", onPointerUp, true);
      doc.removeEventListener("pointercancel", onPointerUp, true);
      doc.removeEventListener("focusout", onFocusOut, true);
      win.removeEventListener("blur", cancel);
    },
  };
}
