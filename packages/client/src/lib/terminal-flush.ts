import type { Terminal } from "@xterm/xterm";

interface XtermInternals {
  _core?: {
    _writeBuffer?: {
      flushSync?(): void;
      _writeBuffer?: unknown[];
      _bufferOffset?: number;
    };
  };
}

const writeBufferOf = (term: object) =>
  (term as Terminal & XtermInternals)._core?._writeBuffer;

/**
 * Has xterm parse what was written to it now rather than on its timer, where xterm still has the
 * internal it takes; else the timer does. Every chunk xterm still holds is parsed, even those of a
 * write loop under way that were parsed already: call it outside one only.
 */
export function flushWrites(term: object): void {
  writeBufferOf(term)?.flushSync?.();
}

/** How many writes xterm holds and has not parsed yet, or undefined where xterm does not tell. */
export function unparsedWrites(term: object): number | undefined {
  const buffer = writeBufferOf(term);
  const chunks = buffer?._writeBuffer;
  const offset = buffer?._bufferOffset;
  if (!Array.isArray(chunks) || typeof offset !== "number") return undefined;
  return Math.max(0, chunks.length - offset);
}
