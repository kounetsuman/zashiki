import type { ClientMessage } from "@zashiki/shared";

import {
  defaultWebSocketFactory,
  type WebSocketFactory,
  WS_OPEN,
} from "./websocket-like.js";

export interface TermSocketHandlers {
  onOpen?(): void;
  /** pty output (the server sends text frames, but binary frames are also decoded). */
  onData?(data: string): void;
  /**
   * Called only on a server-initiated disconnect (not called when close() is invoked).
   * code is the server's close code (4404 = termId not registered).
   */
  onClose?(code?: number): void;
}

export type TermSelectMessage = Extract<ClientMessage, { t: "term.select" }>;

export interface TermSocketHandle {
  /** pty input (keystrokes), sent as a text frame. */
  send(data: string): boolean;
  /**
   * Switches the Cockpit Terminal this term shows, as a binary frame. Sent here rather than on
   * /ws/control so that keys typed after it cannot reach the server before it.
   */
  select(msg: TermSelectMessage): boolean;
  close(): void;
}

/**
 * /ws/term/<termId> client: pty input/output, plus the terminal switch that has to stay in order with
 * the input. Other control such as flow-control ACKs is handled on the /ws/control side.
 */
export function openTermSocket(
  url: string,
  handlers: TermSocketHandlers,
  createWebSocket: WebSocketFactory = defaultWebSocketFactory,
): TermSocketHandle {
  const ws = createWebSocket(url);
  // Avoid async reads via Blob (so binary frames can be decoded synchronously)
  if (ws.binaryType !== undefined) ws.binaryType = "arraybuffer";
  let closedByUser = false;
  // Per-connection streaming decoder: even if a UTF-8 multibyte sequence is split at a
  // WS frame boundary, it is completed in the next frame, preventing mojibake from U+FFFD replacement.
  const decoder = new TextDecoder();

  ws.addEventListener("open", () => {
    if (!closedByUser) handlers.onOpen?.();
  });
  ws.addEventListener("message", (ev) => {
    if (closedByUser) return;
    const d = (ev as { data: unknown }).data;
    if (typeof d === "string") handlers.onData?.(d);
    else if (d instanceof ArrayBuffer)
      handlers.onData?.(decoder.decode(d, { stream: true }));
  });
  ws.addEventListener("close", (ev) => {
    if (!closedByUser) handlers.onClose?.((ev as { code?: number }).code);
  });
  ws.addEventListener("error", () => undefined); // close always follows

  const sendFrame = (data: string | Uint8Array): boolean => {
    if (ws.readyState !== WS_OPEN) return false;
    try {
      ws.send(data);
      return true;
    } catch {
      return false;
    }
  };

  return {
    send: sendFrame,
    select(msg: TermSelectMessage): boolean {
      return sendFrame(new TextEncoder().encode(JSON.stringify(msg)));
    },
    close(): void {
      closedByUser = true;
      ws.close();
    },
  };
}
