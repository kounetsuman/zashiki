/**
 * Identifier for the view chosen via the footer's view-switch icons. Add future views to this union.
 * The session list is always pinned (not switchable), so it is not included here.
 */
export type ViewId = "activity" | "backgroundTasks" | "notification";

/**
 * Registration info for the view-switch icons in the footer. A future view becomes switchable
 * simply by adding an entry of this type to VIEW_DEFS (no extra branching in App).
 */
export interface ViewDef {
  id: ViewId;
  /** i18n key for the accessible label (aria-label / title). */
  labelKey: string;
  /** Switch icon name (Material Symbols Outlined ligature). */
  icon: string;
  /**
   * Keyboard shortcut for switching. Fires on Ctrl+Alt+<key> (uses different modifiers
   * from the existing view-local Ctrl-N/X, so it doesn't collide).
   */
  shortcutKey: string;
}

/**
 * The order of the footer switch icons = the order of this array. A future view becomes switchable
 * simply by adding one line here. shortcutKey fires on Ctrl+Alt+<key>. It uses different modifiers
 * from Cmd+N (new session) and the view-local Ctrl-N/X, so it doesn't collide.
 */
export const VIEW_DEFS: readonly ViewDef[] = [
  {
    id: "activity",
    labelKey: "view.activity",
    icon: "bolt",
    shortcutKey: "a",
  },
  {
    id: "backgroundTasks",
    labelKey: "view.backgroundTasks",
    icon: "timer",
    shortcutKey: "b",
  },
  {
    id: "notification",
    labelKey: "view.notification",
    icon: "notifications",
    shortcutKey: "n",
  },
];

/** The view Cmd+B opens when no view has been open yet in this app session. */
export const FIRST_VIEW: ViewId = VIEW_DEFS[0]?.id ?? "activity";

/**
 * Clamps the context menu's position within the viewport (prevents overflow at the right/bottom edges).
 * Estimates height from the item count (roughly 28px per item + padding). Shared by the SESSION LIST
 * row/org menu and TabBar's tab menu (aligns clamp behavior across all three paths). A menu that has
 * turned into something wider passes its own width.
 */
export function clampMenuPos(
  x: number,
  y: number,
  itemCount = 1,
  width = 200,
): { x: number; y: number } {
  const MENU_H = 12 + itemCount * 28;
  return {
    x: Math.max(0, Math.min(x, window.innerWidth - width)),
    y: Math.max(0, Math.min(y, window.innerHeight - MENU_H)),
  };
}

/** localStorage key (follows notify.ts's "zk.*" convention; moved to single selection). */
export const VIEWS_SELECTED_KEY = "zk.views.selected";

/** Persisted value for the all-views-closed state (does not collide with any ViewId). */
export const PANEL_CLOSED_VALUE = "none";

type StoragePart = Pick<Storage, "getItem" | "setItem">;

/** Type guard determining whether the given value is a ViewId registered in VIEW_DEFS. */
export function isViewId(value: unknown): value is ViewId {
  return typeof value === "string" && VIEW_DEFS.some((d) => d.id === value);
}

/**
 * Reads the persisted selected view (pure function, storage injectable). Anything other than a
 * registered view id — missing, `none`, unknown — reads as closed (null). Does not read the old
 * `zk.views.visibility` (JSON of multiple visible views).
 */
export function loadSelectedView(storage: StoragePart | null): ViewId | null {
  const raw = storage?.getItem(VIEWS_SELECTED_KEY);
  return isViewId(raw) ? raw : null;
}

/**
 * The view Cmd+B leaves shown: closes an open view, otherwise reopens the last one opened in this
 * app session (or FIRST_VIEW when none has been).
 */
export function toggledLeftAreaView(
  selected: ViewId | null,
  lastOpened: ViewId | null,
): ViewId | null {
  if (selected !== null) return null;
  return lastOpened ?? FIRST_VIEW;
}

/** Persists the selected view (raw id string; closed state is `none`; storage injectable). */
export function saveSelectedView(
  storage: StoragePart | null,
  id: ViewId | null,
): void {
  storage?.setItem(VIEWS_SELECTED_KEY, id ?? PANEL_CLOSED_VALUE);
}
