import { useCallback, useState } from "react";

export const SESSION_INFO_TABS = [
  "links",
  "images",
  "pastedTexts",
  "commits",
  "stats",
  "timeline",
] as const;

export type SessionInfoTab = (typeof SESSION_INFO_TABS)[number];

/**
 * Which tab of the Session Info View is showing, or `null` while it is closed. It follows the active
 * Cockpit Terminal, and closes as soon as none is active so it cannot reappear later on its own.
 */
export function useSessionInfoTab(activeCockpitTerminalId: string | null): {
  tab: SessionInfoTab | null;
  show(tab: SessionInfoTab): void;
  hide(): void;
} {
  const [tab, setTab] = useState<SessionInfoTab | null>(null);
  if (tab !== null && activeCockpitTerminalId === null) setTab(null);
  const show = useCallback((next: SessionInfoTab) => setTab(next), []);
  const hide = useCallback(() => setTab(null), []);
  return { tab: activeCockpitTerminalId === null ? null : tab, show, hide };
}

/** Only links are known without the Cockpit Terminals API; the other tabs load through it. */
export function availableSessionInfoTabs(
  hasCockpitTerminalsApi: boolean,
): readonly SessionInfoTab[] {
  return hasCockpitTerminalsApi ? SESSION_INFO_TABS : ["links"];
}
