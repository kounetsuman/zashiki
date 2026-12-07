import type { ServerMessage } from "@zashiki/shared";
import { terminalsToRelease } from "../lib/live-terminals.js";
import type { TerminalViewSession } from "../ui/TerminalView.js";
import { type RecoverableTerm, recoverTerm } from "./term-recovery.js";
import type { TermAttachStatus } from "./terminal-session.js";

export interface LiveTerminalSession
  extends TerminalViewSession,
    RecoverableTerm {
  select(cockpitTerminalId: string): void;
  onStatus(fn: (s: TermAttachStatus) => void): () => void;
  dispose(): void;
}

export interface LiveTerminal {
  readonly cockpitTerminalId: string;
  readonly session: LiveTerminalSession;
  /** Its history has been written once, so showing it needs no replay. */
  readonly live: boolean;
}

interface Entry {
  terminal: LiveTerminal;
  lastShown: number;
  cells: number;
  offStatus: () => void;
  /** Re-attached on purpose to replay its full history, so the drop in between is no loss. */
  reloading: boolean;
}

/**
 * The Cockpit Terminals kept attached in the background, each on a session of its own, so a switch
 * to one shows it as it is. Within `budgetBytes` of xterm buffers; over it the least recently shown
 * is let go (the shown one never is).
 */
export class LiveTerminalPool {
  private readonly entries = new Map<string, Entry>();
  private readonly forgotten = new Set<string>();
  private snapshot: readonly LiveTerminal[] = [];
  private shown: string | null = null;
  private budgetBytes = Number.POSITIVE_INFINITY;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly options: {
      createSession(): LiveTerminalSession;
      now?(): number;
    },
  ) {}

  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  readonly getSnapshot = (): readonly LiveTerminal[] => this.snapshot;

  isLive(cockpitTerminalId: string): boolean {
    return this.entries.get(cockpitTerminalId)?.terminal.live ?? false;
  }

  /** `cockpitTerminalId` is shown: it is kept from now on, attaching it if it is not yet. */
  show(cockpitTerminalId: string): void {
    this.shown = cockpitTerminalId;
    const now = (this.options.now ?? Date.now)();
    const entry = this.entries.get(cockpitTerminalId);
    if (entry) {
      entry.lastShown = now;
      this.releaseOverBudget(false);
      return;
    }
    if (this.forgotten.has(cockpitTerminalId)) return;
    const session = this.options.createSession();
    session.select(cockpitTerminalId);
    this.entries.set(cockpitTerminalId, {
      terminal: { cockpitTerminalId, session, live: false },
      lastShown: now,
      cells: 0,
      reloading: false,
      offStatus: session.onStatus((status) => {
        if (status !== "attached") this.markNotLive(cockpitTerminalId, status);
      }),
    });
    this.releaseOverBudget(true);
  }

  markLive(cockpitTerminalId: string): void {
    const entry = this.entries.get(cockpitTerminalId);
    if (!entry) return;
    entry.reloading = false;
    if (entry.terminal.live) return;
    entry.terminal = { ...entry.terminal, live: true };
    this.publish();
  }

  /** Re-attaches `cockpitTerminalId` so its full history is replayed, keeping it shown meanwhile. */
  reloadHistory(cockpitTerminalId: string): void {
    const entry = this.entries.get(cockpitTerminalId);
    if (!entry) return;
    entry.reloading = true;
    entry.terminal.session.reconnect();
  }

  private markNotLive(
    cockpitTerminalId: string,
    status: TermAttachStatus,
  ): void {
    const entry = this.entries.get(cockpitTerminalId);
    if (!entry?.terminal.live) return;
    if (entry.reloading && status === "opening") return;
    entry.reloading = false;
    entry.terminal = { ...entry.terminal, live: false };
    this.publish();
  }

  setCells(cockpitTerminalId: string, cells: number): void {
    const entry = this.entries.get(cockpitTerminalId);
    if (!entry) return;
    entry.cells = cells;
    this.releaseOverBudget(false);
  }

  setBudget(budgetBytes: number): void {
    this.budgetBytes = budgetBytes;
    this.releaseOverBudget(false);
  }

  /** Lets go of every kept terminal not in `cockpitTerminalIds`. */
  keepOnly(cockpitTerminalIds: ReadonlySet<string>): void {
    for (const id of [...this.forgotten]) {
      if (!cockpitTerminalIds.has(id)) this.forgotten.delete(id);
    }
    const gone = [...this.entries.keys()].filter(
      (id) => !cockpitTerminalIds.has(id),
    );
    for (const id of gone) this.release(id);
    if (gone.length > 0) this.publish();
  }

  /** Lets go of `cockpitTerminalId` for as long as it exists, as when its view can no longer draw it. */
  forget(cockpitTerminalId: string): void {
    this.forgotten.add(cockpitTerminalId);
    if (!this.entries.has(cockpitTerminalId)) return;
    this.release(cockpitTerminalId);
    this.publish();
  }

  /** Re-attaches the kept terminal a term.reconnect or unknown_term is about. */
  handleMessage(m: ServerMessage): void {
    for (const { terminal } of this.entries.values()) {
      recoverTerm(m, terminal.session);
    }
  }

  dispose(): void {
    for (const id of [...this.entries.keys()]) this.release(id);
    this.publish();
  }

  private release(cockpitTerminalId: string): void {
    const entry = this.entries.get(cockpitTerminalId);
    entry?.offStatus();
    entry?.terminal.session.dispose();
    this.entries.delete(cockpitTerminalId);
  }

  private releaseOverBudget(changed: boolean): void {
    const released = terminalsToRelease(
      [...this.entries.values()].map((e) => ({
        cockpitTerminalId: e.terminal.cockpitTerminalId,
        lastShown: e.lastShown,
        cells: e.cells,
      })),
      this.shown,
      this.budgetBytes,
    );
    for (const id of released) this.release(id);
    if (changed || released.length > 0) this.publish();
  }

  private publish(): void {
    this.snapshot = [...this.entries.values()].map((e) => e.terminal);
    for (const fn of [...this.listeners]) fn();
  }
}
