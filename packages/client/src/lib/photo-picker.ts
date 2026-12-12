import type { CockpitTerminalInfo } from "@zashiki/shared";

/** A column entry of the photo picker: the recommended terminals, or one org's terminals. */
export type PickerGroup =
  | { kind: "recommended"; terminals: CockpitTerminalInfo[] }
  | { kind: "org"; org: string; terminals: CockpitTerminalInfo[] };

export interface PickerSelection {
  group: number;
  row: number;
}

/**
 * The picker's columns: the recommended terminals first (in the server's order, skipping ones that
 * have closed since), then each org that has a terminal to paste into, in the org order. A terminal
 * whose process has exited cannot take a paste, so it is not offered.
 */
export function pickerGroups(
  terminals: readonly CockpitTerminalInfo[],
  orgs: readonly string[],
  recommended: readonly string[],
): PickerGroup[] {
  const open = terminals.filter((t) => t.state !== "exited");
  const byId = new Map(open.map((t) => [t.cockpitTerminalId, t]));
  const picks = recommended.flatMap((id) => byId.get(id) ?? []);
  const orgOrder = [...orgs, ...open.map((t) => t.org)];
  const groups: PickerGroup[] = [...new Set(orgOrder)].flatMap((org) => {
    const members = open.filter((t) => t.org === org);
    return members.length > 0
      ? [{ kind: "org" as const, org, terminals: members }]
      : [];
  });
  return picks.length > 0
    ? [{ kind: "recommended", terminals: picks }, ...groups]
    : groups;
}

/**
 * What the user has chosen, by identity, so it stays put when columns or rows come and go. A null
 * terminal is the row under each column's terminals that opens a new Cockpit Terminal.
 */
export interface PickerChoice {
  groupKey: string;
  cockpitTerminalId: string | null;
}

export function groupKey(group: PickerGroup): string {
  return group.kind === "org" ? `org:${group.org}` : group.kind;
}

/** The choice at a position, or null when there is no column to choose in. */
export function choiceAt(
  groups: readonly PickerGroup[],
  selection: PickerSelection,
): PickerChoice | null {
  const group = groups[selection.group];
  if (group === undefined) return null;
  return {
    groupKey: groupKey(group),
    cockpitTerminalId:
      group.terminals[selection.row]?.cockpitTerminalId ?? null,
  };
}

/**
 * Where a choice is now. A column that has gone falls back to the first column, and a terminal that has
 * gone falls back to the top of its column; nothing else moves the selection.
 */
export function locateChoice(
  groups: readonly PickerGroup[],
  choice: PickerChoice | null,
): PickerSelection {
  if (choice === null) return clampSelection(groups, { group: 0, row: 0 });
  const group = groups.findIndex((g) => groupKey(g) === choice.groupKey);
  if (group === -1) return clampSelection(groups, { group: 0, row: 0 });
  const terminals = groups[group]?.terminals ?? [];
  if (choice.cockpitTerminalId === null)
    return { group, row: terminals.length };
  const row = terminals.findIndex(
    (t) => t.cockpitTerminalId === choice.cockpitTerminalId,
  );
  return { group, row: row === -1 ? 0 : row };
}

/** Keeps a selection inside the columns after they change under it. */
export function clampSelection(
  groups: readonly PickerGroup[],
  selection: PickerSelection,
): PickerSelection {
  const group = Math.min(selection.group, Math.max(groups.length - 1, 0));
  const newTerminalRow = groups[group]?.terminals.length ?? 0;
  return { group, row: Math.min(selection.row, newTerminalRow) };
}

/** Moves within the shown column, stopping at its ends. */
export function moveRow(
  groups: readonly PickerGroup[],
  selection: PickerSelection,
  delta: number,
): PickerSelection {
  return clampSelection(groups, {
    group: selection.group,
    row: Math.max(selection.row + delta, 0),
  });
}

/** Moves to another column, starting at its first terminal. */
export function moveGroup(
  groups: readonly PickerGroup[],
  selection: PickerSelection,
  delta: number,
): PickerSelection {
  const group = Math.min(
    Math.max(selection.group + delta, 0),
    Math.max(groups.length - 1, 0),
  );
  return group === selection.group
    ? selection
    : clampSelection(groups, { group, row: 0 });
}

export function selectedTerminal(
  groups: readonly PickerGroup[],
  selection: PickerSelection,
): CockpitTerminalInfo | null {
  return groups[selection.group]?.terminals[selection.row] ?? null;
}

/** Whether the selection is on the row that opens a new Cockpit Terminal. */
export function isNewTerminalRow(
  groups: readonly PickerGroup[],
  selection: PickerSelection,
): boolean {
  return selection.row === (groups[selection.group]?.terminals.length ?? 0);
}

/**
 * The org a new Cockpit Terminal opens in until the user picks one: the shown org column's own org,
 * or in the recommended column the org of the selected (else the first) recommendation.
 */
export function newTerminalOrg(
  groups: readonly PickerGroup[],
  selection: PickerSelection,
  orgs: readonly string[],
): string | null {
  const group = groups[selection.group];
  if (group?.kind === "org") return group.org;
  const terminal =
    group?.terminals[selection.row] ?? group?.terminals[0] ?? null;
  return terminal?.org ?? orgs[0] ?? null;
}
