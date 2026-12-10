/**
 * The Cockpit Terminal whose screen the main area shows: a kept frame when one is shown, otherwise
 * the main frame's, which in live mode is the terminal it holds rather than the selection.
 */
export function shownCockpitTerminalId({
  live,
  mainHeld,
  selected,
  shownKept,
}: {
  live: boolean;
  mainHeld: string | null;
  selected: string | null;
  shownKept: string | undefined;
}): string | null {
  return shownKept ?? (live ? mainHeld : selected);
}
