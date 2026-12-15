import type { Notification, NotificationLevel } from "@zashiki/shared";

export interface LocalNotice {
  level: NotificationLevel;
  title: string;
  body: string | null;
  /** Defaults to true for errors, which stay up until closed. */
  sticky?: boolean;
}

function noticeIdPrefix(key: string): string {
  return `local:${key}:`;
}

/**
 * A notification raised by this window alone (never sent to the server or listed in the NOTIFICATION
 * view), shown through the shared Toaster. One per `key`: a new one replaces the last under a fresh
 * id, so a toast the user closed appears again on the next failure. Errors stay up until closed.
 */
export function replaceLocalNotice(
  notices: readonly Notification[],
  key: string,
  notice: LocalNotice,
  seq: number,
  now: number,
): Notification[] {
  const prefix = noticeIdPrefix(key);
  return [
    ...notices.filter((n) => !n.id.startsWith(prefix)),
    {
      id: `${prefix}${seq}`,
      ...notice,
      createdAt: now,
      sticky: notice.sticky ?? notice.level === "error",
      dismissible: true,
    },
  ];
}

/** Drops the notice under `key`, e.g. once the action that failed has succeeded; unchanged if none. */
export function clearLocalNotice(
  notices: readonly Notification[],
  key: string,
): readonly Notification[] {
  const prefix = noticeIdPrefix(key);
  return notices.some((n) => n.id.startsWith(prefix))
    ? notices.filter((n) => !n.id.startsWith(prefix))
    : notices;
}
