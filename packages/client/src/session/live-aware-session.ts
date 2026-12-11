import type { AppSession } from "../App.js";
import { noteSwitch, type OpeningListener } from "../lib/terminal-open-log.js";
import type { LiveTerminalPool } from "./live-terminal-pool.js";

/**
 * The main terminal, left on what it holds while a terminal kept live is shown instead: selecting
 * one kept live sends no select, so the server replays nothing. When the selected one stops being
 * kept live (let go over the budget, or popped out), the main terminal takes it over.
 */
export class LiveAwareSession implements AppSession {
  private selected: string | null = null;
  private held: string | null = null;
  private existing: ReadonlySet<string> | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly offPool: () => void;

  constructor(
    private readonly inner: AppSession,
    private readonly pool: Pick<LiveTerminalPool, "isLive" | "subscribe">,
  ) {
    this.offPool = pool.subscribe(() => this.takeOverIfLetGo());
  }

  /** The Cockpit Terminal the main terminal holds. */
  readonly getHeld = (): string | null => this.held;

  readonly subscribeHeld = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  select(cockpitTerminalId: string): void {
    if (this.selected !== cockpitTerminalId) noteSwitch(cockpitTerminalId);
    this.selected = cockpitTerminalId;
    if (this.pool.isLive(cockpitTerminalId) && this.held !== cockpitTerminalId)
      return;
    this.hold(cockpitTerminalId);
  }

  /** The Cockpit Terminals that exist; the main terminal moves off one once it is closed. */
  setCockpitTerminals(ids: ReadonlySet<string>): void {
    this.existing = ids;
    const { held, selected } = this;
    if (held === null || ids.has(held)) return;
    if (selected !== null && ids.has(selected)) this.hold(selected);
  }

  dispose(): void {
    this.offPool();
  }

  private takeOverIfLetGo(): void {
    const selected = this.selected;
    if (selected === null || selected === this.held) return;
    if (this.existing !== null && !this.existing.has(selected)) return;
    if (!this.pool.isLive(selected)) this.hold(selected);
  }

  private hold(cockpitTerminalId: string): void {
    this.inner.select(cockpitTerminalId);
    if (this.held === cockpitTerminalId) return;
    this.held = cockpitTerminalId;
    for (const fn of [...this.listeners]) fn();
  }

  setPoppedOut(ids: ReadonlySet<string>): void {
    this.inner.setPoppedOut?.(ids);
  }
  start(cols: number, rows: number): void {
    this.inner.start(cols, rows);
  }
  input(data: string): void {
    this.inner.input(data);
  }
  resize(cols: number, rows: number): void {
    this.inner.resize(cols, rows);
  }
  onOpening(listener: OpeningListener): () => void {
    return this.inner.onOpening?.(listener) ?? (() => undefined);
  }
  reportWidthMismatch(
    ...args: Parameters<AppSession["reportWidthMismatch"]>
  ): boolean {
    return this.inner.reportWidthMismatch(...args);
  }
  notifyWritten(chars: number): void {
    this.inner.notifyWritten(chars);
  }
  onData(fn: (data: string) => void): () => void {
    return this.inner.onData(fn);
  }
  getStatus(): ReturnType<AppSession["getStatus"]> {
    return this.inner.getStatus();
  }
  onStatus(fn: Parameters<AppSession["onStatus"]>[0]): () => void {
    return this.inner.onStatus(fn);
  }
  debugSnapshot(): ReturnType<AppSession["debugSnapshot"]> {
    return this.inner.debugSnapshot();
  }
  getTermId(): string | null {
    return this.inner.getTermId();
  }
  reconnect(): void {
    this.inner.reconnect();
  }
  retryLostTerm(): void {
    this.inner.retryLostTerm();
  }
  suspend(): void {
    this.inner.suspend();
  }
  resume(): void {
    this.inner.resume();
  }
}
