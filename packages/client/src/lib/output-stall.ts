export const OUTPUT_STALL_MS = 10_000;

/**
 * Tells once when something owed to a terminal makes no progress for `OUTPUT_STALL_MS`, so a
 * terminal left blank can be told apart from one still busy. Time while the page is hidden does not
 * count: timers barely run there.
 */
export class OutputStallWatch {
  /** When the wait for progress started; null while nothing is owed. */
  private since: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private reported = false;

  constructor(
    private readonly options: {
      isHidden(): boolean;
      stalled(waitedMs: number): void;
      now?(): number;
    },
  ) {}

  /** Something is owed; the wait starts now unless one is already under way. */
  expect(): void {
    if (this.since !== null || this.reported) return;
    this.since = this.now();
    this.lookIn(OUTPUT_STALL_MS);
  }

  /** Progress was made: the wait starts again if more is owed, and ends otherwise. */
  progressed(stillOwed: boolean): void {
    this.reported = false;
    if (!stillOwed) {
      this.dispose();
      return;
    }
    this.since = this.now();
    if (this.timer === null) this.lookIn(OUTPUT_STALL_MS);
  }

  /** The page came into view: what was owed is waited for from now. */
  seen(): void {
    if (this.since !== null) this.since = this.now();
  }

  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.since = null;
  }

  private now(): number {
    return this.options.now?.() ?? performance.now();
  }

  private lookIn(ms: number): void {
    this.timer = setTimeout(() => this.look(), ms);
  }

  private look(): void {
    this.timer = null;
    if (this.since === null) return;
    if (this.options.isHidden()) {
      this.since = this.now();
      this.lookIn(OUTPUT_STALL_MS);
      return;
    }
    const waited = this.now() - this.since;
    if (waited < OUTPUT_STALL_MS) {
      this.lookIn(OUTPUT_STALL_MS - waited);
      return;
    }
    this.since = null;
    this.reported = true;
    this.options.stalled(Math.round(waited));
  }
}
