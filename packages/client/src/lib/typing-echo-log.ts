import type { TerminalInputEntry } from "@zashiki/shared";
import { watchBlocked } from "./terminal-open-log.js";

/** A run of typing ends when no key comes for this long. */
const RUN_ENDS_AFTER_MS = 3000;
/** How long after the pause an echo still on its way is waited for. */
const ECHO_GIVE_UP_MS = 30_000;
/**
 * Output this recent, other than the first chunk after a key, means the terminal is streaming, and the
 * next chunk is not a key's echo.
 */
const STREAMING_WITHIN_MS = 300;

interface Waiting {
  readonly sentAt: number;
  arrivedAt: number | null;
  /** The chunk count that holds the echo; it is in once this many chunks are written. */
  writtenBy: number;
}

interface Run {
  readonly opId: string;
  readonly cockpitTerminalId: string;
  readonly since: number;
  readonly blocked: { blockedMs(): number; stop(): void };
  keys: number;
  arrives: number[];
  echoes: number[];
}

/**
 * Times typed keys in one terminal view until their echo is parsed, and logs one line per run of
 * typing. `received` and `written` are told of every output chunk, in the order xterm takes them.
 */
export class TypingEchoLog {
  private run: Run | null = null;
  private waiting: Waiting | null = null;
  private lastOutputAt = Number.NEGATIVE_INFINITY;
  private typedSinceOutput = false;
  private receivedChunks = 0;
  private writtenChunks = 0;
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  private endWhenEchoed = false;

  constructor(
    private readonly log: (entry: TerminalInputEntry) => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  typed(cockpitTerminalId: string): void {
    const at = this.now();
    if (this.run && this.run.cockpitTerminalId !== cockpitTerminalId)
      this.end();
    this.run ??= {
      opId: crypto.randomUUID(),
      cockpitTerminalId,
      since: at,
      blocked: watchBlocked(this.now),
      keys: 0,
      arrives: [],
      echoes: [],
    };
    this.run.keys += 1;
    this.typedSinceOutput = true;
    if (this.waiting === null && at - this.lastOutputAt >= STREAMING_WITHIN_MS)
      this.waiting = { sentAt: at, arrivedAt: null, writtenBy: 0 };
    this.endWhenEchoed = false;
    if (this.endTimer !== null) clearTimeout(this.endTimer);
    this.endTimer = setTimeout(() => this.paused(), RUN_ENDS_AFTER_MS);
  }

  received(): void {
    const at = this.now();
    this.receivedChunks += 1;
    if (!this.typedSinceOutput) this.lastOutputAt = at;
    this.typedSinceOutput = false;
    const w = this.waiting;
    if (w && w.arrivedAt === null) {
      w.arrivedAt = at;
      w.writtenBy = this.receivedChunks;
    }
  }

  written(): void {
    this.writtenChunks += 1;
    const w = this.waiting;
    if (!w || w.arrivedAt === null || this.writtenChunks < w.writtenBy) return;
    this.waiting = null;
    this.run?.arrives.push(w.arrivedAt - w.sentAt);
    this.run?.echoes.push(this.now() - w.sentAt);
    if (this.endWhenEchoed) this.end();
  }

  /** Another terminal is shown: output from now on is not the echo of what was typed. */
  switched(): void {
    this.end();
  }

  dispose(): void {
    if (this.endTimer !== null) clearTimeout(this.endTimer);
    this.run?.blocked.stop();
    this.run = null;
    this.waiting = null;
  }

  /** The slowest echoes are the ones worth logging, so one still on its way is waited for. */
  private paused(): void {
    if (this.waiting === null) {
      this.end();
      return;
    }
    this.endWhenEchoed = true;
    this.endTimer = setTimeout(() => this.end(), ECHO_GIVE_UP_MS);
  }

  private end(): void {
    const run = this.run;
    this.endWhenEchoed = false;
    if (this.endTimer !== null) clearTimeout(this.endTimer);
    this.endTimer = null;
    this.run = null;
    this.waiting = null;
    if (!run) return;
    run.blocked.stop();
    const ms = (n: number): number => Math.max(0, Math.round(n));
    this.log({
      kind: "operation",
      op: "terminal.input",
      opId: run.opId,
      cockpitTerminalId: run.cockpitTerminalId,
      totalMs: ms(this.now() - run.since),
      outcome: "ended",
      keys: run.keys,
      measured: run.echoes.length,
      ...spread("arrive", run.arrives.map(ms)),
      ...spread("echo", run.echoes.map(ms)),
      blockedMs: ms(run.blocked.blockedMs()),
    });
  }
}

/** Nearest-rank percentile of sorted values. */
function percentile(sorted: number[], p: number): number {
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? 0;
}

function spread(
  name: "arrive" | "echo",
  values: number[],
): Partial<TerminalInputEntry> {
  if (values.length === 0) return {};
  const sorted = [...values].sort((a, b) => a - b);
  return {
    [`${name}P50Ms`]: percentile(sorted, 0.5),
    [`${name}P90Ms`]: percentile(sorted, 0.9),
    [`${name}MaxMs`]: sorted[sorted.length - 1],
  };
}
