import type { IBuffer } from "@xterm/xterm";

export const BLANK_CHECK_MS = 2000;

const UNSEEN =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences
  /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[ -/]*[0-~]|[\x00-\x20\x7f]/g;

/** How many characters of `output` would be seen: neither control sequences nor blanks. */
export function seenChars(output: string): number {
  return output.replace(UNSEEN, "").length;
}

/** Whether nothing is in `buffer`. */
export function isBlank(buffer: Pick<IBuffer, "getLine" | "length">): boolean {
  for (let y = 0; y < buffer.length; y++) {
    if (buffer.getLine(y)?.translateToString(true).trim()) return false;
  }
  return true;
}

/**
 * Looks once, `BLANK_CHECK_MS` after the first output since `rebuilt` or after coming into view,
 * whether the terminal is blank in spite of what it was written.
 */
export class BlankTerminalWatch {
  private writtenChars = 0;
  private looked = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly options: {
      /** Null while the terminal is out of sight: it is looked at once `seen` again. */
      isBlank(): boolean | null;
      found(writtenChars: number): void;
    },
  ) {}

  /** The terminal's history is being rebuilt: what was written before it no longer counts. */
  rebuilt(): void {
    this.dispose();
    this.writtenChars = 0;
    this.looked = false;
  }

  /** The terminal came into view. */
  seen(): void {
    this.dispose();
    this.looked = false;
    if (this.writtenChars > 0) this.lookLater();
  }

  received(output: string): void {
    if (this.looked) return;
    this.writtenChars += seenChars(output);
    if (this.writtenChars > 0) this.lookLater();
  }

  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private lookLater(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const blank = this.options.isBlank();
      if (blank === null) return;
      this.looked = true;
      if (blank) this.options.found(this.writtenChars);
    }, BLANK_CHECK_MS);
  }
}
