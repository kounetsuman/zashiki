import {
  activityIdsForCockpitTerminal,
  type Notification,
} from "@zashiki/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { createForeground } from "../lib/foreground.js";
import type { SessionToast } from "../state/session-toast-model.js";

export interface ActivityAutoReadOptions {
  notifications: readonly Notification[];
  seenIds: readonly string[];
  selectedCockpitTerminalId: string | null;
  markRead(ids: readonly string[]): void;
}

/**
 * Marks the selected Cockpit Terminal's ACTIVITY entries read while the app is in the foreground, pop-out windows included;
 * entries that arrive in the background are read on return. A terminal opened from its toast is the
 * exception: only the entry behind the toast is read, and the older unread ones stay unread until
 * the terminal is selected again.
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
  const [foreground] = useState(() => createForeground());
  const [focusCount, setFocusCount] = useState(0);

  useEffect(
    () => foreground.watch(() => setFocusCount((n) => n + 1)),
    [foreground],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusCount re-runs this on return to the foreground
  useEffect(() => {
    if (keptUnread.current?.cockpitTerminalId !== selectedCockpitTerminalId)
      keptUnread.current = null;
    if (selectedCockpitTerminalId === null || !foreground.isForeground())
      return;
    const kept = keptUnread.current?.ids;
    const ids = activityIdsForCockpitTerminal(
      notifications,
      selectedCockpitTerminalId,
    ).filter((id) => kept?.has(id) !== true);
    if (ids.length > 0) markRead(ids);
  }, [
    selectedCockpitTerminalId,
    notifications,
    markRead,
    foreground,
    focusCount,
  ]);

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
