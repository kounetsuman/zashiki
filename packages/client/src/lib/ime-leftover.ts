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
 * Empties xterm's hidden textarea as soon as input is sent, and again on keyup for the character the
 * browser inserts after a key was sent, so sent text cannot be cut out of it again
 * (xtermjs/xterm.js#6325). xterm has already read the textarea when it sends; a conversion still
 * open is left for xterm to read.
 */
export function emptyTextareaAfterSend(
  root: HTMLElement,
  textarea: HTMLTextAreaElement,
): { afterSend: () => void; detach: () => void } {
  let composing = false;
  let sentSinceKeyup = false;
  const emptyUnlessComposing = (): void => {
    if (!composing) textarea.value = "";
  };
  const onStart = (): void => {
    composing = true;
  };
  const onEnd = (): void => {
    composing = false;
  };
  const onKeyup = (ev: Event): void => {
    if (ev.target !== textarea || !sentSinceKeyup || composing) return;
    textarea.value = "";
    sentSinceKeyup = false;
  };
  textarea.addEventListener("compositionstart", onStart);
  textarea.addEventListener("compositionend", onEnd);
  root.addEventListener("keyup", onKeyup, true);
  return {
    afterSend: () => {
      sentSinceKeyup = true;
      emptyUnlessComposing();
    },
    detach: () => {
      textarea.removeEventListener("compositionstart", onStart);
      textarea.removeEventListener("compositionend", onEnd);
      root.removeEventListener("keyup", onKeyup, true);
    },
  };
}
