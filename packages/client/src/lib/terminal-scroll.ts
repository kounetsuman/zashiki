import type { Terminal } from "@xterm/xterm";

/** Scroll without the smooth scroll, which would still be under way as the next output arrives. */
export function scrollInstantly(
  term: Pick<Terminal, "options">,
  scroll: () => void,
): void {
  const smoothScrollDuration = term.options.smoothScrollDuration;
  term.options.smoothScrollDuration = 0;
  scroll();
  term.options.smoothScrollDuration = smoothScrollDuration;
}
