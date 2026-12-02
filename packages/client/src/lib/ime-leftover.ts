/**
 * Empties xterm's hidden input textarea once a confirmed IME conversion has been sent. xterm clears
 * it only on paste, so converted text would otherwise stay there and be resent with the letters the
 * IME's alphanumeric mode delivers afterwards. The emptying waits one tick after `compositionend`
 * so it runs after xterm's own deferred send of the conversion.
 */
export function emptyTextareaAfterComposition(
  textarea: HTMLTextAreaElement,
): () => void {
  let composing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onStart = (): void => {
    composing = true;
  };
  const onEnd = (): void => {
    composing = false;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (!composing) textarea.value = "";
    }, 0);
  };
  textarea.addEventListener("compositionstart", onStart);
  textarea.addEventListener("compositionend", onEnd);
  return () => {
    clearTimeout(timer);
    textarea.removeEventListener("compositionstart", onStart);
    textarea.removeEventListener("compositionend", onEnd);
  };
}
