import type { CockpitTerminalInfo, Notification } from "@zashiki/shared";
import { effectiveCustomTitle, type TitleMap } from "./conversation-title.js";

/**
 * Puts the session's name in the body of each ACTIVITY entry: the user's own title, else the title
 * recorded with the event, else the live one (entries saved before titles were recorded). An entry
 * whose body is an error message keeps it after the name.
 */
export function nameActivitySessions(
  entries: readonly Notification[],
  cockpitTerminals: readonly CockpitTerminalInfo[],
  titles: TitleMap,
): Notification[] {
  const terminals = new Map(
    cockpitTerminals.map((s) => [s.cockpitTerminalId, s]),
  );
  return entries.map((n) => {
    const terminal =
      n.cockpitTerminalId === undefined
        ? undefined
        : terminals.get(n.cockpitTerminalId);
    if (terminal === undefined) return n;
    const custom = effectiveCustomTitle(titles, terminal);
    if (n.level === "error") {
      const name = custom ?? terminal.title ?? terminal.name;
      return { ...n, body: n.body === null ? name : `${name}: ${n.body}` };
    }
    return { ...n, body: custom ?? n.body ?? terminal.title };
  });
}
