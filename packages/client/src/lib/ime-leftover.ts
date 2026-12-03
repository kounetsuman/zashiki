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
  root.addEventListener("compositionstart", onStart, true);
  root.addEventListener("compositionend", onEnd, true);
  return () => {
    root.removeEventListener("compositionstart", onStart, true);
    root.removeEventListener("compositionend", onEnd, true);
  };
}

/**
 * Empties xterm's hidden textarea one tick after a send, so text already sent cannot be cut out of it
 * again (xtermjs/xterm.js#6325). A pending emptying yields to a new key: xterm diffs the textarea
 * across a keydown.
 */
export function emptyTextareaAfterSend(
  root: HTMLElement,
  textarea: HTMLTextAreaElement,
): { afterSend: () => void; detach: () => void } {
  let composing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  const onStart = (): void => {
    composing = true;
  };
  const onEnd = (): void => {
    composing = false;
  };
  const onKeydown = (ev: Event): void => {
    if (ev.target === textarea) cancel();
  };
  textarea.addEventListener("compositionstart", onStart);
  textarea.addEventListener("compositionend", onEnd);
  root.addEventListener("keydown", onKeydown, true);
  return {
    afterSend: () => {
      cancel();
      timer = setTimeout(() => {
        timer = undefined;
        if (!composing) textarea.value = "";
      }, 0);
    },
    detach: () => {
      cancel();
      textarea.removeEventListener("compositionstart", onStart);
      textarea.removeEventListener("compositionend", onEnd);
      root.removeEventListener("keydown", onKeydown, true);
    },
  };
}
