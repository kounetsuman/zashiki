import { z } from "zod";

/** The folder the photo shelf watches until Settings names another. */
export const DEFAULT_PHOTO_FOLDER = "~/Downloads";

/** How many of the last-arrived images the shelf lists (the server keeps the same number). */
export const PHOTO_SHELF_SIZE = 10;

export const photoEntrySchema = z.object({
  name: z.string(),
  arrivedMs: z.number(),
  /** Whether the name appeared in the folder after the server began watching it. */
  arrived: z.boolean().catch(false).default(false),
});

export type PhotoEntry = z.infer<typeof photoEntrySchema>;

export const photosPrepareResponseSchema = z.object({
  paths: z.array(z.string()),
});

/** The paths to paste for a drop on a terminal, and how many dropped items were not files. */
export const photosPrepareDroppedResponseSchema = z.object({
  paths: z.array(z.string()),
  skipped: z.number(),
});

export type PreparedDrop = z.infer<typeof photosPrepareDroppedResponseSchema>;

/**
 * What the bar shows: `selected` holds names in paste order; `offered` holds the new names already
 * put into the selection once, so one the user deselected stays deselected as the listing refreshes.
 */
export interface PhotoShelfSelection {
  selected: string[];
  offered: string[];
}

export const EMPTY_PHOTO_SHELF_SELECTION: PhotoShelfSelection = {
  selected: [],
  offered: [],
};

export function newestPhotoArrival(photos: readonly PhotoEntry[]): number {
  return photos.reduce((max, p) => Math.max(max, p.arrivedMs), 0);
}

/**
 * Images that arrived after the latest one already handled (pasted or ignored), earliest first. Only
 * a name new to the folder and not handled before counts: opening a photo also moves its arrival time.
 */
export function newPhotos(
  photos: readonly PhotoEntry[],
  handledArrivedMs: number,
  handledNames: readonly string[] = [],
): PhotoEntry[] {
  return photos
    .filter(
      (p) =>
        p.arrived &&
        p.arrivedMs > handledArrivedMs &&
        !handledNames.includes(p.name),
    )
    .sort((a, b) => a.arrivedMs - b.arrivedMs || a.name.localeCompare(b.name));
}

export function photoShelfShown(
  photos: readonly PhotoEntry[],
  handledArrivedMs: number,
  handledNames: readonly string[] = [],
): boolean {
  return newPhotos(photos, handledArrivedMs, handledNames).length > 0;
}

/** The names to remember as handled: the arrived photos listed now, plus earlier ones still listed. */
export function handledPhotoNames(
  photos: readonly PhotoEntry[],
  previous: readonly string[],
): string[] {
  const listed = new Set(photos.map((p) => p.name));
  const now = photos.filter((p) => p.arrived).map((p) => p.name);
  return [...new Set([...previous.filter((n) => listed.has(n)), ...now])];
}

/**
 * The selection for a fresh listing: names no longer listed drop out, and images not offered before
 * join the end of the selection, oldest first.
 */
export function reconcilePhotoSelection(
  prev: PhotoShelfSelection,
  photos: readonly PhotoEntry[],
  handledArrivedMs: number,
  handledNames: readonly string[] = [],
): PhotoShelfSelection {
  const listed = new Set(photos.map((p) => p.name));
  const arrived = newPhotos(photos, handledArrivedMs, handledNames)
    .map((p) => p.name)
    .filter((name) => !prev.offered.includes(name));
  return {
    selected: [
      ...prev.selected.filter((name) => listed.has(name)),
      ...arrived.filter((name) => !prev.selected.includes(name)),
    ],
    offered: [...prev.offered.filter((name) => listed.has(name)), ...arrived],
  };
}

/**
 * Clears what was clicked, while the names offered before stay offered. `keep` names the images that
 * arrived and are not handled yet, which stay selected as their bar offered them.
 */
export function clearPhotoSelection(
  prev: PhotoShelfSelection,
  keep: readonly string[] = [],
): PhotoShelfSelection {
  return {
    selected: prev.selected.filter((name) => keep.includes(name)),
    offered: prev.offered,
  };
}

export function togglePhotoSelection(
  prev: PhotoShelfSelection,
  name: string,
): PhotoShelfSelection {
  const selected = prev.selected.includes(name)
    ? prev.selected.filter((n) => n !== name)
    : [...prev.selected, name];
  return { ...prev, selected };
}

/** The 1-based paste position of `name`, or null when it is not selected. */
export function photoPasteNumber(
  selection: PhotoShelfSelection,
  name: string,
): number | null {
  const i = selection.selected.indexOf(name);
  return i < 0 ? null : i + 1;
}

/** A path as a terminal pastes a dropped file: each space escaped with a backslash. */
export function escapePastedPath(path: string): string {
  return path.replaceAll(" ", "\\ ");
}

function hasControlChar(path: string): boolean {
  return [...path].some((c) => c < " " || c === "\x7f");
}

/**
 * One bracketed paste of the paths, separated by spaces. Never ends with Enter. Null when a path holds
 * a control character, which could end the paste early and submit the rest.
 */
export function photoPasteInput(paths: readonly string[]): string | null {
  if (paths.some(hasControlChar)) return null;
  return `\x1b[200~${paths.map(escapePastedPath).join(" ")}\x1b[201~`;
}

function baseName(path: string): string {
  return (path.split("/").pop() ?? "").normalize("NFC");
}

/**
 * The paths of a drop, in the order they were dragged: the paths last dragged on the Mac, when their
 * file names are exactly the dropped files' names. Null when they differ, since then the paths belong
 * to another drag.
 */
export function droppedFilePaths(
  droppedNames: readonly string[],
  draggedPaths: readonly string[],
): string[] | null {
  if (droppedNames.length === 0) return null;
  const dropped = droppedNames.map((n) => n.normalize("NFC")).sort();
  const dragged = draggedPaths.map(baseName).sort();
  const same =
    dropped.length === dragged.length &&
    dropped.every((name, i) => name === dragged[i]);
  return same ? [...draggedPaths] : null;
}
