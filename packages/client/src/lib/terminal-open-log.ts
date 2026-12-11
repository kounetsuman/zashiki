import type { Terminal } from "@xterm/xterm";
import type { TerminalOpenEntry } from "@zashiki/shared";

export type OpeningCause = TerminalOpenEntry["cause"];

/** One opening of a terminal, as the session that asks the server for it knows it. */
export interface Opening {
  /** Sent to the server, so its log line for this opening carries the same id. */
  readonly opId: string;
  readonly cockpitTerminalId: string;
  readonly cause: OpeningCause;
  /** `performance.now()` when it was asked for. */
  readonly since: number;
}

export interface OpeningListener {
  begun(opening: Opening): void;
  ended(outcome: "left" | "disconnected"): void;
}

const BLOCKED_INTERVAL_MS = 10;
/** A timer later than this was held up; anything less is the timer's own inaccuracy. */
const BLOCKED_TOLERANCE_MS = 4;
/** An opening still not over by then is no longer watched for a busy main thread. */
const BLOCKED_WATCH_MS = 60_000;

/** Adds up how long the main thread kept a timer waiting, until `stop`. */
export function watchBlocked(now: () => number): {
  blockedMs(): number;
  stop(): void;
} {
  const started = now();
  let last = started;
  let blocked = 0;
  const look = (): void => {
    const at = now();
    const late = at - last - BLOCKED_INTERVAL_MS;
    last = at;
    // Timers of a page out of sight are slowed down on purpose.
    if (late > BLOCKED_TOLERANCE_MS && !document.hidden) blocked += late;
    if (at - started > BLOCKED_WATCH_MS) clearInterval(timer);
  };
  const timer = setInterval(look, BLOCKED_INTERVAL_MS);
  return {
    blockedMs: () => blocked,
    stop: () => clearInterval(timer),
  };
}

/** Where xterm parses what it was written; null when this xterm has none to measure. */
function parserOf(
  term: Terminal,
): { parse(...args: unknown[]): unknown } | null {
  const core = (
    term as unknown as {
      _core?: {
        _inputHandler?: { parse?: (...args: unknown[]) => unknown };
      };
    }
  )._core;
  const handler = core?._inputHandler;
  return typeof handler?.parse === "function"
    ? (handler as { parse(...args: unknown[]): unknown })
    : null;
}

interface Measuring {
  readonly opening: Opening;
  readonly keptLive: boolean;
  readonly blocked: { blockedMs(): number; stop(): void };
  firstByteAt: number | null;
  replayEndedAt: number | null;
  settledAt: number | null;
  replayChars: number;
  sizeChanges: number;
  pullBacks: number;
  resizeMs: number;
  parseMs: number;
}

/** Openings already logged, which a view mounted later is told of but must not log again. */
const finished = new WeakSet<Opening>();

/** Measures the openings of one terminal view and logs each as it ends. */
export class TerminalOpenLog {
  private measuring: Measuring | null = null;
  private readonly restoreParser: () => void;

  constructor(
    private readonly term: Terminal,
    private readonly log: (entry: TerminalOpenEntry) => void,
    private readonly now: () => number = () => performance.now(),
  ) {
    const parser = parserOf(term);
    const parse = parser?.parse;
    if (!parser || !parse) {
      this.restoreParser = () => undefined;
      return;
    }
    parser.parse = (...args) => {
      const { measuring } = this;
      if (!measuring) return parse.apply(parser, args);
      const started = this.now();
      try {
        return parse.apply(parser, args);
      } finally {
        measuring.parseMs += this.now() - started;
      }
    };
    this.restoreParser = () => {
      parser.parse = parse;
    };
  }

  isMeasuring(): boolean {
    return this.measuring !== null;
  }

  begin(opening: Opening, { keptLive = false } = {}): void {
    this.end("left");
    if (lastSwitch?.cockpitTerminalId === opening.cockpitTerminalId)
      lastSwitch = null;
    if (finished.has(opening)) return;
    this.measuring = {
      opening,
      keptLive,
      blocked: watchBlocked(this.now),
      firstByteAt: null,
      replayEndedAt: null,
      settledAt: null,
      replayChars: 0,
      sizeChanges: 0,
      pullBacks: 0,
      resizeMs: 0,
      parseMs: 0,
    };
  }

  /** Output arrived; `replayStarts` when it begins the history. */
  received(chars: number, replayStarts: boolean): void {
    const m = this.measuring;
    if (!m) return;
    if (replayStarts) m.firstByteAt ??= this.now();
    if (m.firstByteAt !== null && m.replayEndedAt === null)
      m.replayChars += chars;
  }

  resize(run: () => void): void {
    const m = this.measuring;
    if (!m) {
      run();
      return;
    }
    const started = this.now();
    try {
      run();
    } finally {
      m.sizeChanges += 1;
      m.resizeMs += this.now() - started;
    }
  }

  pullBack(run: () => void): void {
    if (this.measuring) this.measuring.pullBacks += 1;
    this.resize(run);
  }

  replayEnded(): void {
    if (this.measuring) this.measuring.replayEndedAt ??= this.now();
  }

  /** The redraw after the replay is in; all that is left is for it to be drawn. */
  settled(): void {
    if (this.measuring) this.measuring.settledAt ??= this.now();
  }

  end(outcome: TerminalOpenEntry["outcome"]): void {
    const m = this.measuring;
    if (!m) return;
    this.measuring = null;
    m.blocked.stop();
    finished.add(m.opening);
    const now = this.now();
    const ms = (n: number): number => Math.max(0, Math.round(n));
    this.log({
      kind: "operation",
      op: "terminal.open",
      opId: m.opening.opId,
      cockpitTerminalId: m.opening.cockpitTerminalId,
      totalMs: ms(now - m.opening.since),
      outcome,
      cause: m.opening.cause,
      keptLive: m.keptLive || (outcome === "shown" && m.firstByteAt === null),
      replayChars: m.replayChars,
      sizeChanges: m.sizeChanges,
      pullBacks: m.pullBacks,
      rows: this.term.buffer.normal.length,
      ...(m.firstByteAt !== null
        ? { firstByteMs: ms(m.firstByteAt - m.opening.since) }
        : {}),
      parseMs: ms(m.parseMs),
      resizeMs: ms(m.resizeMs),
      blockedMs: ms(m.blocked.blockedMs()),
      ...(m.settledAt !== null && m.replayEndedAt !== null
        ? { settleMs: ms(m.settledAt - m.replayEndedAt) }
        : {}),
      ...(m.settledAt !== null && outcome === "shown"
        ? { drawMs: ms(now - m.settledAt) }
        : {}),
    });
  }

  /** Stops measuring without a line, as the view goes away while the opening goes on. */
  dispose(): void {
    this.measuring?.blocked.stop();
    this.measuring = null;
    this.restoreParser();
  }
}

/** How long a switch may take to reach the view that shows it. */
const SWITCH_NOTED_FOR_MS = 5000;
let lastSwitch: { cockpitTerminalId: string; at: number } | null = null;

/** Notes when a switch was asked for, for a terminal shown without asking the server. */
export function noteSwitch(cockpitTerminalId: string): void {
  lastSwitch = { cockpitTerminalId, at: performance.now() };
}

/** When the switch to `cockpitTerminalId` was asked for, or now when none was noted. Taken once. */
export function takeSwitchTime(cockpitTerminalId: string): number {
  const now = performance.now();
  const noted = lastSwitch;
  if (noted?.cockpitTerminalId !== cockpitTerminalId) return now;
  lastSwitch = null;
  return now - noted.at < SWITCH_NOTED_FOR_MS ? noted.at : now;
}
