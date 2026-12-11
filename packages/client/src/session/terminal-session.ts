import type {
  ClientMessage,
  TermSizeStep,
  TermWidthMismatchMessage,
} from "@zashiki/shared";
import { tallyWrittenBytes } from "@zashiki/shared";

import { reconnectDelayMs } from "../lib/backoff.js";
import type { Opening, OpeningListener } from "../lib/terminal-open-log.js";
import type { ControlLike } from "../ws/control.js";
import type { TermSocketHandle, TermSocketHandlers } from "../ws/term.js";

export type TermAttachStatus =
  | "idle"
  | "waiting-control"
  | "opening"
  | "attached"
  | "reconnecting"
  | "disposed";

export interface TerminalSessionOptions {
  control: ControlLike;
  /** Opens /ws/term/<termId> (backed by openTermSocket + URL assembly in ws/term.ts). */
  openTermSocket(
    termId: string,
    handlers: TermSocketHandlers,
  ): TermSocketHandle;
  generateTermId?(): string;
  /** Accumulate this many written chars from xterm.js before sending term.ack. */
  ackThresholdChars?: number;
  retryDelayMs?(attempt: number): number;
  /** An id for each opening of a terminal, for the logs. Omitted, openings are not logged. */
  generateOpId?(): string;
  /** Why the first opening happens: `keep_live` for a terminal made ready in the background. */
  firstOpeningCause?: "first" | "keep_live";
}

/** One look at a screen its program draws wider than, as the view sees it. */
export type WidthMismatchReading = Omit<
  TermWidthMismatchMessage,
  "t" | "termId" | "sizes"
>;

const SIZES_KEPT = 16;
const DEFAULT_ACK_THRESHOLD = 64 * 1024;
/**
 * Maximum number of re-attaches of the same termId on 4404 (server still
 * processing term.open). If term.open itself failed (e.g. work_not_found), the
 * entry will never be created, so once the limit is exceeded we start over with
 * a new termId + term.open.
 */
const MAX_SAME_TERM_REATTACHES = 4;

/**
 * Connection orchestration for a single terminal view (1 view = 1 termId =
 * 1 /ws/term connection = 1 zk-* session).
 *
 * - term.open (control) -> /ws/term connection -> initial term.ack(0) enables ACK-based flow control
 * - On a server-initiated disconnect, reopen with a "new termId" after backoff
 *   (the old termId's server-side registration is cleaned up on disconnect
 *   detection; reusing the same ID is avoided because it hits the term_exists
 *   race). The visible window is preserved by carrying the cockpitTerminalId over in
 *   term.open.
 * - ACKs accumulated while control is down are re-queued and flushed when control recovers
 */
export class TerminalSession {
  private readonly options: TerminalSessionOptions;
  private readonly offControlStatus: () => void;
  private status: TermAttachStatus = "idle";
  private cols = 80;
  private rows = 24;
  /** The cols/rows sent in the most recent term.open. Used to decide whether resize must be re-sent on attach. */
  private openedCols = 80;
  private openedRows = 24;
  /** The sizes last sent or meant to be, oldest first, for a width mismatch report. */
  private readonly sizes: {
    step: TermSizeStep;
    cols: number;
    rows: number;
    at: number;
  }[] = [];
  private cockpitTerminalId: string | null = null;
  private termId: string | null = null;
  private socket: TermSocketHandle | null = null;
  private pendingAck = 0;
  private attempt = 0;
  private sameTermReattaches = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** The scheduled retry opens a new termId (false while reattaching the same termId on 4404). */
  private retryReopens = false;
  private started = false;
  /** State where no terminal is attached because there are 0 cockpit terminals (suppresses respawn). */
  private suspended = false;
  /** Control went down while a term was held, or refused a send, so a resize may never have reached the server. */
  private viewStateUnsynced = false;
  /** The opening under way, until the connection it was asked on is lost. */
  private opening: Opening | null = null;
  private openedBefore = false;
  private readonly openingListeners = new Set<OpeningListener>();
  private readonly dataListeners = new Set<(data: string) => void>();
  private readonly statusListeners = new Set<(s: TermAttachStatus) => void>();

  constructor(options: TerminalSessionOptions) {
    this.options = options;
    this.offControlStatus = options.control.onStatus((s) => {
      if (this.status === "disposed") return;
      if (s !== "open") {
        if (this.termId !== null) this.viewStateUnsynced = true;
        return;
      }
      if (this.status === "waiting-control") {
        this.tryOpen();
      } else if (this.status === "attached") {
        if (this.viewStateUnsynced) this.resyncViewState();
        // Flush ACKs accumulated while control was down (releases the server-side pause)
        if (this.pendingAck > 0) this.flushAck(0);
      }
    });
  }

  getStatus(): TermAttachStatus {
    return this.status;
  }

  getTermId(): string | null {
    return this.termId;
  }

  /** Diagnostic snapshot for debug mode. */
  debugSnapshot(): {
    status: TermAttachStatus;
    attempt: number;
    pendingAck: number;
    cockpitTerminalId: string | null;
    termId: string | null;
    suspended: boolean;
  } {
    return {
      status: this.status,
      attempt: this.attempt,
      pendingAck: this.pendingAck,
      cockpitTerminalId: this.cockpitTerminalId,
      termId: this.termId,
      suspended: this.suspended,
    };
  }

  onData(fn: (data: string) => void): () => void {
    this.dataListeners.add(fn);
    return () => this.dataListeners.delete(fn);
  }

  /** Told of each opening of a terminal, starting with the one under way. */
  onOpening(listener: OpeningListener): () => void {
    this.openingListeners.add(listener);
    if (this.opening) listener.begun(this.opening);
    return () => this.openingListeners.delete(listener);
  }

  private beginOpening(reopened: boolean): void {
    const { cockpitTerminalId } = this;
    if (cockpitTerminalId === null || this.suspended) return;
    const opId = this.options.generateOpId?.();
    if (opId === undefined) return;
    const again = reopened ? "reconnect" : "switch";
    this.opening = {
      opId,
      cockpitTerminalId,
      cause: this.openedBefore
        ? again
        : (this.options.firstOpeningCause ?? "first"),
      since: performance.now(),
    };
    this.openedBefore = true;
    for (const listener of this.openingListeners) listener.begun(this.opening);
  }

  private endOpening(outcome: "left" | "disconnected"): void {
    if (this.opening === null) return;
    this.opening = null;
    for (const listener of this.openingListeners) listener.ended(outcome);
  }

  onStatus(fn: (s: TermAttachStatus) => void): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  start(cols: number, rows: number): void {
    if (this.started || this.status === "disposed") return;
    this.started = true;
    this.cols = cols;
    this.rows = rows;
    if (this.suspended) return;
    this.tryOpen();
  }

  /**
   * When cockpit terminals drop to 0, release the terminal and stop reconnecting.
   * Prevents a reconnect right after killing a work from spawning a bare new
   * work. The visible window is gone, so forget it; on resume, re-attach to the
   * work's active window.
   */
  suspend(): void {
    if (this.status === "disposed" || this.suspended) return;
    this.suspended = true;
    this.endOpening("left");
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.termId) {
      this.options.control.send({ t: "term.close", termId: this.termId });
    }
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.termId = null;
    this.cockpitTerminalId = null;
    this.pendingAck = 0;
    this.attempt = 0;
    this.setStatus("idle");
  }

  /** Re-attach the terminal when the session is revived (only if suspended). */
  resume(): void {
    if (this.status === "disposed" || !this.suspended) return;
    this.suspended = false;
    if (this.started) this.tryOpen();
  }

  /** Input to the pty (keystrokes). */
  input(data: string): void {
    this.socket?.send(data);
  }

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    if (this.termId && this.status === "attached") {
      this.sendViewState({
        t: "term.resize",
        termId: this.termId,
        cols,
        rows,
      });
    } else {
      this.noteSize("held", cols, rows);
    }
  }

  reportWidthMismatch(reading: WidthMismatchReading): boolean {
    if (this.termId === null || this.status !== "attached") return false;
    const now = Date.now();
    return this.options.control.send({
      t: "term.reportWidthMismatch",
      termId: this.termId,
      ...reading,
      sizes: this.sizes.map(({ at, ...size }) => ({
        ...size,
        agoMs: Math.max(0, now - at),
      })),
    });
  }

  private noteSize(step: TermSizeStep, cols: number, rows: number): void {
    const at = Date.now();
    const last = this.sizes.at(-1);
    if (last?.step === step && last.cols === cols && last.rows === rows) {
      last.at = at;
      return;
    }
    this.sizes.push({ step, cols, rows, at });
    if (this.sizes.length > SIZES_KEPT) this.sizes.shift();
  }

  /**
   * Window switch. Carried over via cockpitTerminalId across reconnects too. Sent on the term socket so
   * that keys typed after it reach the switched-to terminal; a socket that cannot take it is closing,
   * and its reopen carries the selection in term.open.
   */
  select(cockpitTerminalId: string): void {
    const switched = cockpitTerminalId !== this.cockpitTerminalId;
    this.cockpitTerminalId = cockpitTerminalId;
    if (switched) this.beginOpening(false);
    if (switched && this.retryTimer && this.retryReopens) {
      this.reopen();
      return;
    }
    if (this.termId && this.status === "attached") {
      this.socket?.select({
        t: "term.select",
        termId: this.termId,
        cockpitTerminalId,
        ...(switched ? this.openingId() : {}),
      });
    }
  }

  private openingId(): { opId?: string } {
    return this.opening ? { opId: this.opening.opId } : {};
  }

  /**
   * Sends a resize. One that control drops is not retried on its own; it is flagged so it is sent again
   * once control reopens, since the server keeps the last one it saw.
   */
  private sendViewState(
    msg: Extract<ClientMessage, { t: "term.resize" }>,
  ): void {
    const sent = this.options.control.send(msg);
    if (!sent) this.viewStateUnsynced = true;
    this.noteSize(sent ? "sent" : "dropped", msg.cols, msg.rows);
  }

  private resyncViewState(): void {
    const termId = this.termId;
    if (termId === null) return;
    this.viewStateUnsynced = false;
    this.sendViewState({
      t: "term.resize",
      termId,
      cols: this.cols,
      rows: this.rows,
    });
  }

  /** Called from xterm.js's write-completion callback (chars = number of chars written). */
  notifyWritten(chars: number): void {
    this.flushAck(chars);
  }

  /**
   * Server-initiated re-attach instruction (term.reconnect, e.g. after restore).
   * Discards the old connection and immediately reopens with a new termId + the
   * currently visible cockpitTerminalId.
   */
  reconnect(): void {
    this.endOpening("disconnected");
    this.reopen();
  }

  private reopen(): void {
    if (this.status === "disposed" || !this.started) return;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.attempt = 0;
    this.tryOpen();
  }

  /**
   * Answer to unknown_term for this term. Reopens with a new termId through the backoff without
   * resetting the attempt count: a term lost on every reopen would otherwise loop at round-trip speed.
   */
  retryLostTerm(): void {
    if (this.status === "disposed" || !this.started || this.suspended) return;
    if (this.retryTimer) return;
    this.endOpening("disconnected");
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.clearScreen();
    this.scheduleRetry(null);
  }

  dispose(): void {
    if (this.status === "disposed") return;
    this.offControlStatus();
    this.endOpening("left");
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.termId) {
      this.options.control.send({ t: "term.close", termId: this.termId });
    }
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.setStatus("disposed");
  }

  private setStatus(s: TermAttachStatus): void {
    if (this.status === s) return;
    this.status = s;
    for (const fn of this.statusListeners) fn(s);
  }

  private tryOpen(): void {
    if (this.status === "disposed" || this.suspended) return;
    if (this.opening === null) this.beginOpening(true);
    if (this.options.control.getStatus() !== "open") {
      this.setStatus("waiting-control");
      return;
    }
    const termId = (
      this.options.generateTermId ?? (() => crypto.randomUUID())
    )();
    this.termId = termId;
    this.viewStateUnsynced = false;
    this.sameTermReattaches = 0;
    this.pendingAck = 0;
    this.openedCols = this.cols;
    this.openedRows = this.rows;
    this.setStatus("opening");
    const sent = this.options.control.send({
      t: "term.open",
      termId,
      ...(this.cockpitTerminalId !== null
        ? { cockpitTerminalId: this.cockpitTerminalId }
        : {}),
      cols: this.cols,
      rows: this.rows,
      ...this.openingId(),
    });
    if (!sent) {
      this.setStatus("waiting-control");
      return;
    }
    this.noteSize("opened", this.cols, this.rows);
    this.connectSocket(termId);
  }

  private connectSocket(termId: string): void {
    this.socket = this.options.openTermSocket(termId, {
      onOpen: () => {
        if (this.status === "disposed" || this.termId !== termId) return;
        // Don't reset attempt here: a successful handshake happens before termId
        // verification, so it's not proof of success (reset it in onData instead).
        this.setStatus("attached");
        // The initial ACK with bytes=0 enables ACK-based flow control
        this.options.control.send({ t: "term.ack", termId, bytes: 0 });
        // Reflect cols/rows that changed before attach (during opening). If the
        // initial fit ran with cells undetermined and term.open was sent with an
        // undersized value, a subsequent onRender re-fit that runs before attach
        // has its term.resize swallowed, so re-send it on attach (to match the
        // owned PTY to the actual render width). Skip the send if it equals
        // what term.open already carried.
        if (this.cols !== this.openedCols || this.rows !== this.openedRows) {
          this.sendViewState({
            t: "term.resize",
            termId,
            cols: this.cols,
            rows: this.rows,
          });
        }
        // Reflect the window selected before attach (during opening)
        // (select-window is idempotent even if it was included in term.open)
        if (this.cockpitTerminalId !== null) {
          this.socket?.select({
            t: "term.select",
            termId,
            cockpitTerminalId: this.cockpitTerminalId,
            ...this.openingId(),
          });
        }
      },
      onData: (data) => {
        if (this.termId !== termId) return;
        this.attempt = 0;
        for (const fn of this.dataListeners) fn(data);
      },
      onClose: (code) => {
        if (this.status === "disposed" || this.termId !== termId) return;
        this.socket = null;
        // 4404 just means the server hasn't processed term.open yet (the WS
        // handshake succeeds before termId verification). Re-sending term.open
        // would cause term_exists, so re-attach only the WS with the same termId
        // (with a limit).
        const reattach =
          code === 4404 && this.sameTermReattaches < MAX_SAME_TERM_REATTACHES;
        if (reattach) this.sameTermReattaches += 1;
        // When the session leaves the alternate screen, the old display (initial
        // screen, etc.) lingers. Clear the visible screen so it isn't shown while
        // waiting to reconnect. For an immediate 4404 re-attach, the PTY is still
        // alive, so keep the display valid.
        if (!reattach) {
          this.endOpening("disconnected");
          this.clearScreen();
        }
        this.scheduleRetry(reattach ? termId : null);
      },
    });
  }

  private clearScreen(): void {
    for (const fn of this.dataListeners) fn("\x1b[H\x1b[2J");
  }

  private scheduleRetry(reattachTermId: string | null): void {
    if (this.retryTimer || this.status === "disposed" || this.suspended) return;
    this.setStatus("reconnecting");
    const delayFn = this.options.retryDelayMs ?? reconnectDelayMs;
    const delay = delayFn(this.attempt);
    this.attempt += 1;
    this.retryReopens = reattachTermId === null;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (reattachTermId !== null && this.termId === reattachTermId) {
        this.connectSocket(reattachTermId);
      } else {
        this.tryOpen();
      }
    }, delay);
  }

  /** Update and send the accumulated ACK. Re-queue whatever couldn't be sent. */
  private flushAck(chars: number): void {
    if (this.status === "disposed" || this.termId === null) return;
    const threshold = this.options.ackThresholdChars ?? DEFAULT_ACK_THRESHOLD;
    const { pending, ackBytes } = tallyWrittenBytes(
      this.pendingAck,
      chars,
      threshold,
    );
    this.pendingAck = pending;
    if (ackBytes > 0) {
      const sent = this.options.control.send({
        t: "term.ack",
        termId: this.termId,
        bytes: ackBytes,
      });
      if (!sent) this.pendingAck += ackBytes;
    }
  }
}
