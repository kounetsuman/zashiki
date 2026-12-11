import {
  type ClientMessage,
  type LogEntry,
  type LogRecord,
  logEntrySchema,
  MAX_LOG_RECORDS_PER_REPORT,
} from "@zashiki/shared";

export const LOG_QUEUE_CAPACITY = 200;
export const INPUT_LOG_QUEUE_CAPACITY = 2000;
export const INPUT_LOG_INTERVAL_MS = 1000;
export const LOG_MESSAGE_MAX = 500;
const SAME_ERROR_INTERVAL_MS = 60_000;
const ERRORS_REMEMBERED = 100;

type InputEntry = Extract<LogEntry, { kind: "input" }>;

interface LogControl {
  getStatus(): string;
  send(msg: ClientMessage): boolean;
  onStatus(fn: (status: string) => void): () => void;
}

/** A lone half of a surrogate pair, which the server cannot read, becomes U+FFFD. */
const wellFormed = (text: string): string =>
  text.replace(/\p{Surrogate}/gu, "\uFFFD");

/**
 * Sends what the client logs to the server, which writes the files. Records wait here while the
 * server cannot be reached, the oldest let go of first. Logging never throws: whatever goes wrong
 * with it must not reach what is being logged.
 */
export class ClientLog {
  private readonly queue: { at: number; entry: LogEntry }[] = [];
  private readonly inputQueue: { at: number; entry: LogEntry }[] = [];
  private readonly errorsSentAt = new Map<string, number>();
  private dropped = 0;
  private control: LogControl | null = null;
  private inputTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  connect(control: LogControl): () => void {
    this.control = control;
    const offStatus = control.onStatus((status) => {
      if (status !== "open") return;
      this.flush(this.queue);
      this.flush(this.inputQueue);
    });
    this.flush(this.queue);
    return () => {
      offStatus();
      if (this.control === control) this.control = null;
    };
  }

  report(entry: LogEntry): void {
    this.add(this.queue, LOG_QUEUE_CAPACITY, entry);
    this.flush(this.queue);
  }

  /** The same error is reported at most once a minute. */
  error(message: string): void {
    const cut = wellFormed(message.slice(0, LOG_MESSAGE_MAX));
    const now = this.now();
    const last = this.errorsSentAt.get(cut);
    if (last !== undefined && now - last < SAME_ERROR_INTERVAL_MS) return;
    this.errorsSentAt.delete(cut);
    this.errorsSentAt.set(cut, now);
    const [oldest] = this.errorsSentAt.keys();
    if (this.errorsSentAt.size > ERRORS_REMEMBERED && oldest !== undefined)
      this.errorsSentAt.delete(oldest);
    this.report({ kind: "error", message: cut });
  }

  input(entry: Omit<InputEntry, "kind">): void {
    this.add(this.inputQueue, INPUT_LOG_QUEUE_CAPACITY, {
      ...entry,
      kind: "input",
      valueTail: wellFormed(entry.valueTail),
      ...(entry.key !== undefined ? { key: wellFormed(entry.key) } : {}),
      ...(typeof entry.data === "string"
        ? { data: wellFormed(entry.data) }
        : {}),
    });
    if (this.inputTimer !== null) return;
    this.inputTimer = setTimeout(() => {
      this.inputTimer = null;
      this.flush(this.inputQueue);
    }, INPUT_LOG_INTERVAL_MS);
  }

  /** Sends what was typed so far without waiting, as the page goes away. */
  flushInput(): void {
    this.flush(this.inputQueue);
  }

  private add(
    queue: { at: number; entry: LogEntry }[],
    capacity: number,
    entry: LogEntry,
  ): void {
    // One invalid record would have the whole report refused, and wait here for good.
    if (!logEntrySchema.safeParse(entry).success) return;
    queue.push({ at: this.now(), entry });
    if (queue.length > capacity) {
      queue.shift();
      this.dropped = this.dropped + 1;
    }
  }

  private flush(queue: { at: number; entry: LogEntry }[]): void {
    const control = this.control;
    if (control === null || control.getStatus() !== "open") return;
    const now = this.now();
    while (queue.length > 0) {
      const batch = queue.slice(0, MAX_LOG_RECORDS_PER_REPORT);
      const records: LogRecord[] = batch.map(({ at, entry }) => ({
        agoMs: Math.max(0, Math.round(now - at)),
        entry,
      }));
      const dropped = this.dropped;
      if (!control.send({ t: "log.report", records, dropped })) return;
      queue.splice(0, batch.length);
      this.dropped = this.dropped - dropped;
    }
  }
}

export const clientLog = new ClientLog();

/** Raised by browsers when a resize handler resizes again; nothing is wrong. */
const HARMLESS_ERROR = /^ResizeObserver loop/;

export function describeError(error: unknown): string {
  return error instanceof Error
    ? `${error.name}: ${error.message}`
    : String(error);
}

/** Has every error nothing caught reported. */
export function reportUncaughtErrors(
  target: Pick<Window, "addEventListener">,
  log: Pick<ClientLog, "error"> = clientLog,
): void {
  target.addEventListener("error", (ev) => {
    if (HARMLESS_ERROR.test(ev.message)) return;
    const what = ev.error instanceof Error ? ev.error : ev.message;
    const script = ev.filename?.split(/[?#]/)[0]?.split("/").at(-1);
    const where = script ? ` (${script}:${ev.lineno}:${ev.colno})` : "";
    log.error(`${describeError(what).slice(0, 400)}${where}`);
  });
  target.addEventListener("unhandledrejection", (ev) => {
    log.error(`unhandled rejection: ${describeError(ev.reason)}`);
  });
}
