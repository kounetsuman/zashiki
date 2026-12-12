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

/** Keeps a selection inside the columns after they change under it. */
export function clampSelection(
  groups: readonly PickerGroup[],
  selection: PickerSelection,
): PickerSelection {
  const group = Math.min(selection.group, Math.max(groups.length - 1, 0));
  const rows = groups[group]?.terminals.length ?? 0;
  return { group, row: Math.min(selection.row, Math.max(rows - 1, 0)) };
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
