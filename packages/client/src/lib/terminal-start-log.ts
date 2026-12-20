import type {
  CockpitTerminalState,
  StartupStep,
  TerminalStartEntry,
} from "@zashiki/shared";
import { isClaudeRunning } from "@zashiki/shared";
import { watchBlocked } from "./terminal-open-log.js";

export type StartCause = TerminalStartEntry["cause"];

/** What the start log needs of each terminal in a state.sync. */
export interface StartingTerminal {
  cockpitTerminalId: string;
  state: CockpitTerminalState;
  startupStep?: StartupStep;
}

const GIVE_UP_MS = 120_000;

interface Starting {
  readonly opId: string;
  readonly cause: StartCause;
  readonly since: number;
  /** Terminals it must not take: listed before it was asked for, or taken by another start. */
  readonly before: Set<string>;
  readonly blocked: { blockedMs(): number; stop(): void };
  readonly giveUp: ReturnType<typeof setTimeout>;
  cockpitTerminalId: string | null;
  listedAt: number | null;
  stepAt: Partial<Record<StartupStep, number>>;
}

/** Times each new Cockpit Terminal from the press of `+` until its startup card goes away. */
export class TerminalStartLog {
  private starting: Starting[] = [];

  constructor(
    private readonly log: (entry: TerminalStartEntry) => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** A new terminal was asked for while `terminals` were listed. */
  begin(cause: StartCause, terminals: readonly StartingTerminal[]): void {
    const opId = crypto.randomUUID();
    const starting: Starting = {
      opId,
      cause,
      since: this.now(),
      before: new Set(terminals.map((t) => t.cockpitTerminalId)),
      blocked: watchBlocked(this.now),
      giveUp: setTimeout(() => {
        const s = this.starting.find((s) => s.opId === opId);
        if (s) this.end(s, "timeout");
      }, GIVE_UP_MS),
      cockpitTerminalId: null,
      listedAt: null,
      stepAt: {},
    };
    this.starting.push(starting);
  }

  /** The terminals of a state.sync, as it arrives. */
  seen(terminals: readonly StartingTerminal[]): void {
    if (this.starting.length === 0) return;
    const at = this.now();
    for (const s of this.starting) {
      if (s.cockpitTerminalId !== null) continue;
      const added = terminals.find((t) => !s.before.has(t.cockpitTerminalId));
      if (!added) continue;
      s.cockpitTerminalId = added.cockpitTerminalId;
      s.listedAt = at;
      for (const other of this.starting)
        other.before.add(added.cockpitTerminalId);
    }
    for (const s of [...this.starting]) {
      if (s.cockpitTerminalId === null) continue;
      const t = terminals.find(
        (t) => t.cockpitTerminalId === s.cockpitTerminalId,
      );
      if (!t) {
        this.end(s, "closed");
        continue;
      }
      if (t.startupStep !== undefined) {
        s.stepAt[t.startupStep] ??= at;
        continue;
      }
      if (t.state === "starting") continue;
      this.end(s, isClaudeRunning(t.state) ? "ready" : "failed");
    }
  }

  dispose(): void {
    for (const s of this.starting) {
      s.blocked.stop();
      clearTimeout(s.giveUp);
    }
    this.starting = [];
  }

  private end(s: Starting, outcome: TerminalStartEntry["outcome"]): void {
    this.starting = this.starting.filter((other) => other !== s);
    s.blocked.stop();
    clearTimeout(s.giveUp);
    const now = this.now();
    const ms = (at: number | null | undefined): number | undefined =>
      at == null ? undefined : Math.max(0, Math.round(at - s.since));
    const optional = (key: string, at: number | null | undefined) => {
      const value = ms(at);
      return value === undefined ? {} : { [key]: value };
    };
    this.log({
      kind: "operation",
      op: "terminal.start",
      opId: s.opId,
      ...(s.cockpitTerminalId !== null
        ? { cockpitTerminalId: s.cockpitTerminalId }
        : {}),
      totalMs: ms(now) ?? 0,
      outcome,
      cause: s.cause,
      ...optional("listedMs", s.listedAt),
      ...optional("shellMs", s.stepAt.shell),
      ...optional("claudeMs", s.stepAt.claude),
      ...optional("connectMs", s.stepAt.connect),
      ...(outcome === "ready" ? optional("readyMs", now) : {}),
      blockedMs: Math.max(0, Math.round(s.blocked.blockedMs())),
    });
  }
}
