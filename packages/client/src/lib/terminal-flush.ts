import type { Terminal } from "@xterm/xterm";

interface XtermInternals {
  _core?: { _writeBuffer?: { flushSync?(): void } };
}

/**
 * Has xterm parse what was written to it now rather than on its timer, where xterm still has the
 * internal it takes; else the timer does. Every chunk xterm still holds is parsed, even those of a
 * write loop under way that were parsed already: call it outside one only.
 */
export function flushWrites(term: object): void {
  const buffer = (term as Terminal & XtermInternals)._core?._writeBuffer;
  buffer?.flushSync?.();
}
