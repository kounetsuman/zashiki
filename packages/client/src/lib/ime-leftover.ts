/**
 * Keeps a `compositionend` that closes no composition away from xterm, which would resend its hidden
 * textarea from a stale offset (xtermjs/xterm.js#6325). WebKit fires one while typing in ABC.
 */
export function dropCompositionEndWithoutStart(
  root: HTMLElement,
  textarea: HTMLTextAreaElement,
): () => void {
  let composing = false;
  const onStart = (ev: Event): void => {
    if (ev.target === textarea) composing = true;
  };
  const onEnd = (ev: Event): void => {
    if (ev.target !== textarea) return;
    if (!composing) ev.stopPropagation();
    composing = false;
  };
  const onFocus = (ev: Event): void => {
    if (ev.target === textarea) composing = false;
  };
  root.addEventListener("compositionstart", onStart, true);
  root.addEventListener("compositionend", onEnd, true);
  root.addEventListener("focus", onFocus, true);
  return () => {
    root.removeEventListener("compositionstart", onStart, true);
    root.removeEventListener("compositionend", onEnd, true);
    root.removeEventListener("focus", onFocus, true);
  };
}

/**
 * Empties xterm's hidden textarea one tick after a send, so text already sent cannot be cut out of it
 * again (xtermjs/xterm.js#6325). The emptying waits while a key or a conversion is in flight, because
 * xterm reads the textarea after both, and runs on keyup if the key itself sent nothing.
 */
export function emptyTextareaAfterSend(
  root: HTMLElement,
  textarea: HTMLTextAreaElement,
): { afterSend: () => void; detach: () => void } {
  let composing = false;
  let owed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  const schedule = (): void => {
    cancel();
    timer = setTimeout(() => {
      timer = undefined;
      if (composing) return;
      textarea.value = "";
      owed = false;
    }, 0);
  };
  const onStart = (): void => {
    composing = true;
    cancel();
  };
  const onEnd = (): void => {
    composing = false;
    cancel();
  };
  const onFocus = (): void => {
    composing = false;
  };
  const onKeydown = (ev: Event): void => {
    if (ev.target === textarea) cancel();
  };
  const onKeyup = (ev: Event): void => {
    if (ev.target === textarea && owed && !composing) schedule();
  };
  textarea.addEventListener("compositionstart", onStart);
  textarea.addEventListener("compositionend", onEnd);
  textarea.addEventListener("focus", onFocus);
  root.addEventListener("keydown", onKeydown, true);
  root.addEventListener("keyup", onKeyup, true);
  return {
    afterSend: () => {
      owed = true;
      schedule();
    },
    detach: () => {
      cancel();
      textarea.removeEventListener("compositionstart", onStart);
      textarea.removeEventListener("compositionend", onEnd);
      textarea.removeEventListener("focus", onFocus);
      root.removeEventListener("keydown", onKeydown, true);
      root.removeEventListener("keyup", onKeyup, true);
    },
  };
}
