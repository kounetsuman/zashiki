import type { CockpitTerminalInfo } from "@zashiki/shared";

/** How long an armed trash button waits for the second click before returning to normal. */
export const TRASH_ARM_TIMEOUT_MS = 3000;
/** A close the server never carried out stops showing "Deleting…" after this long. */
export const DELETING_GIVE_UP_MS = 15000;

/** A closed row shrinking away, anchored below the row that was above it when it was deleted. */
export interface GoneRow {
  cockpitTerminalId: string;
  /** The row as it was listed, drawn while it shrinks. */
  cockpitTerminal: CockpitTerminalInfo;
  org: string;
  /** The row above it at deletion time; null when it was the first row of its org. */
  afterId: string | null;
  /** Its position in the org at deletion time, used when the row above has gone without a closing row. */
  index: number;
}

export type OrgListItem =
  | { kind: "row"; session: CockpitTerminalInfo }
  | {
      kind: "gone";
      cockpitTerminalId: string;
      cockpitTerminal: CockpitTerminalInfo;
    };

const itemId = (item: OrgListItem): string =>
  item.kind === "row" ? item.session.cockpitTerminalId : item.cockpitTerminalId;

/** The row directly above `cockpitTerminalId` within its org, or null when it is the first. */
export function rowAbove(
  orgRows: CockpitTerminalInfo[],
  cockpitTerminalId: string,
): string | null {
  const index = orgRows.findIndex(
    (s) => s.cockpitTerminalId === cockpitTerminalId,
  );
  return index > 0 ? (orgRows[index - 1]?.cockpitTerminalId ?? null) : null;
}

/**
 * One org's rows with each closing row put back where its row was, so it shrinks away in place
 * and the rows below follow it up. The canonical cases are in trash-delete-model.test.ts.
 */
export function placeGoneRows(
  orgRows: CockpitTerminalInfo[],
  gone: GoneRow[],
): OrgListItem[] {
  const items: OrgListItem[] = orgRows.map((session) => ({
    kind: "row",
    session,
  }));
  // Closing rows stacked on the same anchor keep their deletion order: each goes below the ones
  // already there.
  const insertAt = (start: number, g: GoneRow): void => {
    let at = start;
    while (items[at]?.kind === "gone") at++;
    items.splice(at, 0, {
      kind: "gone",
      cockpitTerminalId: g.cockpitTerminalId,
      cockpitTerminal: g.cockpitTerminal,
    });
  };
  const anchorIndex = (g: GoneRow): number =>
    g.afterId === null ? -1 : items.findIndex((i) => itemId(i) === g.afterId);

  // A closing row can be anchored on another closing row, so place those whose anchor is on the
  // list first, and repeat until no more can be placed.
  let pending = gone;
  for (;;) {
    const blocked = pending.filter(
      (g) => g.afterId !== null && anchorIndex(g) === -1,
    );
    if (blocked.length === pending.length) break;
    for (const g of pending)
      if (!blocked.includes(g)) insertAt(anchorIndex(g) + 1, g);
    pending = blocked;
  }
  for (const g of pending) insertAt(Math.min(g.index, items.length), g);
  return items;
}

/** Keeps an org on screen while its last row is closing, even if no row is left to list it. */
export function withGoneRowOrgs(orgList: string[], gone: GoneRow[]): string[] {
  const missing = [...new Set(gone.map((g) => g.org))].filter(
    (org) => !orgList.includes(org),
  );
  return missing.length === 0 ? orgList : [...orgList, ...missing];
}

/**
 * The anchor to use once closing rows have gone: a gone closing row's place is taken by the row
 * that was above it. `retired` maps a gone closing row to its own anchor.
 */
export function resolveAnchor(
  afterId: string | null,
  retired: ReadonlyMap<string, string | null>,
): string | null {
  let anchor = afterId;
  while (anchor !== null && retired.has(anchor))
    anchor = retired.get(anchor) ?? null;
  return anchor;
}
