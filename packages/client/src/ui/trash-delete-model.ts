import type { CockpitTerminalInfo } from "@zashiki/shared";

/** How long an armed trash button waits for the second click before returning to normal. */
export const TRASH_ARM_TIMEOUT_MS = 3000;
/** How long the "Deleted" placeholder holds the row's place before the list closes up. */
export const GONE_ROW_MS = 2000;
/** A close the server never carried out stops showing "Deleting…" after this long. */
export const DELETING_GIVE_UP_MS = 15000;

/** A closed row's placeholder, anchored below the row that was above it when it was deleted. */
export interface GoneRow {
  cockpitTerminalId: string;
  org: string;
  /** The row above it at deletion time; null when it was the first row of its org. */
  afterId: string | null;
  /** Its position in the org at deletion time, used when the row above has gone without a placeholder. */
  index: number;
}

export type OrgListItem =
  | { kind: "row"; session: CockpitTerminalInfo }
  | { kind: "gone"; cockpitTerminalId: string };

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
 * One org's rows with each placeholder put back where its row was, so the rows below do not move
 * up under the pointer while the placeholder is shown. The canonical cases are in
 * trash-delete-model.test.ts.
 */
export function placeGoneRows(
  orgRows: CockpitTerminalInfo[],
  gone: GoneRow[],
): OrgListItem[] {
  const items: OrgListItem[] = orgRows.map((session) => ({
    kind: "row",
    session,
  }));
  // Placeholders stacked on the same anchor keep their deletion order: each goes below the ones
  // already there.
  const insertAt = (start: number, g: GoneRow): void => {
    let at = start;
    while (items[at]?.kind === "gone") at++;
    items.splice(at, 0, {
      kind: "gone",
      cockpitTerminalId: g.cockpitTerminalId,
    });
  };
  const anchorIndex = (g: GoneRow): number =>
    g.afterId === null ? -1 : items.findIndex((i) => itemId(i) === g.afterId);

  // A placeholder can be anchored on another placeholder, so place those whose anchor is on the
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

/** Keeps an org on screen while its last row's placeholder is shown, even if no row is left to list it. */
export function withGoneRowOrgs(orgList: string[], gone: GoneRow[]): string[] {
  const missing = [...new Set(gone.map((g) => g.org))].filter(
    (org) => !orgList.includes(org),
  );
  return missing.length === 0 ? orgList : [...orgList, ...missing];
}

/**
 * The anchor to use once placeholders have expired: an expired placeholder's place is taken by
 * the row that was above it. `retired` maps an expired placeholder to its own anchor.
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
