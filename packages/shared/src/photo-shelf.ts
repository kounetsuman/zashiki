import { z } from "zod";

/** The folder the photo shelf watches until Settings names another. */
export const DEFAULT_PHOTO_FOLDER = "~/Downloads";

/** How many of the newest images the shelf lists (the server keeps the same number). */
export const PHOTO_SHELF_SIZE = 10;

export const photoEntrySchema = z.object({
  name: z.string(),
  mtimeMs: z.number(),
});

export type PhotoEntry = z.infer<typeof photoEntrySchema>;

export const photosPrepareResponseSchema = z.object({
  paths: z.array(z.string()),
});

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

export function newestPhotoMtime(photos: readonly PhotoEntry[]): number {
  return photos.reduce((max, p) => Math.max(max, p.mtimeMs), 0);
}

/** Images newer than the newest one already handled (pasted or ignored), oldest first. */
export function newPhotos(
  photos: readonly PhotoEntry[],
  handledMtimeMs: number,
): PhotoEntry[] {
  return photos
    .filter((p) => p.mtimeMs > handledMtimeMs)
    .sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
}

export function photoShelfShown(
  photos: readonly PhotoEntry[],
  handledMtimeMs: number,
): boolean {
  return newPhotos(photos, handledMtimeMs).length > 0;
}

/**
 * The selection for a fresh listing: names no longer listed drop out, and images not offered before
 * join the end of the selection, oldest first.
 */
export function reconcilePhotoSelection(
  prev: PhotoShelfSelection,
  photos: readonly PhotoEntry[],
  handledMtimeMs: number,
): PhotoShelfSelection {
  const listed = new Set(photos.map((p) => p.name));
  const arrived = newPhotos(photos, handledMtimeMs)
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

/** One bracketed paste of the paths, separated by spaces. Never ends with Enter. */
export function photoPasteInput(paths: readonly string[]): string {
  return `\x1b[200~${paths.map(escapePastedPath).join(" ")}\x1b[201~`;
}
