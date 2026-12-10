import type { ClientMessage } from "@zashiki/shared";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  type UpdateStatusSource,
  useUpdateInProgress,
} from "./useUpdateInProgress.js";

interface ControlLike extends UpdateStatusSource {
  send(msg: ClientMessage): boolean;
}

export interface SelfUpdate {
  /** True while the flush or install runs (button shows a spinner and is disabled). */
  updating: boolean;
  /** Flush unsaved edits, then send update.perform (a failed or timed-out flush aborts). */
  perform(): void;
}

/** Bounds the pre-update flush so a hung save cannot wedge the Update button forever. */
export const FLUSH_TIMEOUT_MS = 10_000;

function withTimeout(work: Promise<void>, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    work.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/**
 * Drives the header Update button's self-update. `perform` awaits `flushUnsaved` before sending
 * `update.perform` — the update helper SIGTERMs the app, so unflushed edits would die with it.
 * Every client also flushes when an update starts anywhere (`update.status` running/relaunching
 * is broadcast), covering buffers on connections other than the one whose button was clicked.
 * `updating` is true while the server reports an update in progress or the local attempt is in
 * flight, so aborting the local attempt cannot hide another client's running update.
 */
export function useSelfUpdate(
  control: ControlLike,
  flashToast: (message: string) => void,
  t: (key: string, opts?: Record<string, unknown>) => string,
  flushUnsaved: () => Promise<void>,
  showSaveFailure: (error: unknown) => void,
  showUpdateFailure: (detail: string | null) => void,
): SelfUpdate {
  const serverUpdating = useUpdateInProgress(control);
  const [performing, setPerforming] = useState(false);
  // Only a sent request waits on an outcome a reconnect could have swallowed; a flush still in
  // progress settles on its own.
  const awaitingOutcome = useRef(false);

  useEffect(
    () =>
      control.onStatus((s) => {
        if (s !== "open" || !awaitingOutcome.current) return;
        awaitingOutcome.current = false;
        setPerforming(false);
      }),
    [control],
  );

  useEffect(
    () =>
      control.onMessage((m) => {
        if (m.t !== "update.status") return;
        if (m.state === "running" || m.state === "relaunching") {
          // Best-effort drain: the SIGTERM tears down every client, not just the initiator.
          void flushUnsaved().catch(() => {});
          return;
        }
        awaitingOutcome.current = false;
        setPerforming(false);
        if (m.state === "opened") flashToast(t("update.opened"));
        else if (m.state === "failed") showUpdateFailure(m.detail);
      }),
    [control, flashToast, t, flushUnsaved, showUpdateFailure],
  );

  const perform = useCallback(async (): Promise<void> => {
    setPerforming(true);
    try {
      await withTimeout(flushUnsaved(), FLUSH_TIMEOUT_MS);
    } catch (e) {
      setPerforming(false);
      showSaveFailure(e);
      return;
    }
    // Re-asserted after the send: a stale update.status arriving mid-flush may have cleared it.
    if (control.send({ t: "update.perform" })) {
      awaitingOutcome.current = true;
      setPerforming(true);
    } else {
      setPerforming(false);
      showUpdateFailure(null);
    }
  }, [control, flushUnsaved, showSaveFailure, showUpdateFailure]);

  return { updating: serverUpdating || performing, perform };
}
