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
  for (const g of gone) {
    const item: OrgListItem = {
      kind: "gone",
      cockpitTerminalId: g.cockpitTerminalId,
    };
    if (g.afterId === null) {
      items.unshift(item);
      continue;
    }
    const anchor = items.findIndex((i) => itemId(i) === g.afterId);
    if (anchor === -1) items.push(item);
    else items.splice(anchor + 1, 0, item);
  }
  return items;
}
