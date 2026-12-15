import type { CockpitTerminalInfo, Notification } from "@zashiki/shared";
import type { TitleMap } from "./conversation-title.js";

/**
 * Puts the session's name in the body of each ACTIVITY entry, before any message already there: the
 * user's own title, else the title recorded with the event, else the live one (entries saved before
 * titles were recorded).
 */
export function nameActivitySessions(
  entries: readonly Notification[],
  cockpitTerminals: readonly CockpitTerminalInfo[],
  titles: TitleMap,
): Notification[] {
  const liveTitles = new Map(
    cockpitTerminals.map((s) => [s.cockpitTerminalId, s.title]),
  );
  return entries.map((n) => {
    const id = n.cockpitTerminalId ?? "";
    const name = titles[id]?.title || n.sessionTitle || liveTitles.get(id);
    if (!name) return n;
    return { ...n, body: n.body === null ? name : `${name}: ${n.body}` };
  });
}
