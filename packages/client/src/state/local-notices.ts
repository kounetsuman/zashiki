import type { Notification, NotificationLevel } from "@zashiki/shared";

export interface LocalNotice {
  level: NotificationLevel;
  title: string;
  body: string | null;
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
  const prefix = `local:${key}:`;
  return [
    ...notices.filter((n) => !n.id.startsWith(prefix)),
    {
      id: `${prefix}${seq}`,
      ...notice,
      createdAt: now,
      sticky: notice.level === "error",
      dismissible: true,
    },
  ];
}
