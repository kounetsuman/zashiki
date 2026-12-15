import {
  activityIdsForCockpitTerminal,
  type Notification,
} from "@zashiki/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { createViewedTerminals } from "../lib/viewed-terminals.js";
import type { SessionToast } from "../state/session-toast-model.js";

export interface ActivityAutoReadOptions {
  notifications: readonly Notification[];
  seenIds: readonly string[];
  selectedCockpitTerminalId: string | null;
  markRead(ids: readonly string[]): void;
}

/**
 * Marks the ACTIVITY entries of the Cockpit Terminal the user is looking at as read: the selected
 * one while the main window has focus, or a pop-out's own while that has it. Entries that arrive in
 * the background are read on return. A terminal opened from its toast is the exception: only the
 * entry behind the toast is read, and the older unread ones stay unread until the terminal is
 * selected again.
 */
export function useActivityAutoRead({
  notifications,
  seenIds,
  selectedCockpitTerminalId,
  markRead,
}: ActivityAutoReadOptions): {
  /** Call before selecting the toast's terminal. */
  readToastEntry(toast: Pick<SessionToast, "cockpitTerminalId" | "kind">): void;
} {
  const keptUnread = useRef<{
    cockpitTerminalId: string;
    ids: ReadonlySet<string>;
  } | null>(null);
  const [viewed] = useState(() => createViewedTerminals());
  const [focusCount, setFocusCount] = useState(0);

  useEffect(() => viewed.watch(() => setFocusCount((n) => n + 1)), [viewed]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusCount re-runs this on return to the foreground
  useEffect(() => {
    if (keptUnread.current?.cockpitTerminalId !== selectedCockpitTerminalId)
      keptUnread.current = null;
    const kept = keptUnread.current?.ids;
    const ids = viewed
      .ids(selectedCockpitTerminalId)
      .flatMap((id) => activityIdsForCockpitTerminal(notifications, id))
      .filter((id) => kept?.has(id) !== true);
    if (ids.length > 0) markRead(ids);
  }, [selectedCockpitTerminalId, notifications, markRead, viewed, focusCount]);

  const readToastEntry = useCallback(
    ({
      cockpitTerminalId,
      kind,
    }: Pick<SessionToast, "cockpitTerminalId" | "kind">): void => {
      const entry = notifications.find(
        (n) =>
          n.cockpitTerminalId === cockpitTerminalId && n.notifyKind === kind,
      );
      keptUnread.current = {
        cockpitTerminalId,
        ids: new Set(
          activityIdsForCockpitTerminal(
            notifications,
            cockpitTerminalId,
          ).filter((id) => id !== entry?.id && !seenIds.includes(id)),
        ),
      };
      if (entry !== undefined) markRead([entry.id]);
    },
    [notifications, seenIds, markRead],
  );

  return { readToastEntry };
}
