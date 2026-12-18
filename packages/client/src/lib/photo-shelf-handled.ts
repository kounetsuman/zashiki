type StoragePart = Pick<Storage, "getItem" | "setItem">;

/** The latest image arrival time handled (pasted or ignored) on the photo shelf, per watched folder. */
export const PHOTO_SHELF_HANDLED_KEY = "zk.photoShelf.handled";

export type HandledMarks = Record<string, number>;

export function loadHandledMarks(storage: StoragePart | null): HandledMarks {
  if (storage === null) return {};
  try {
    const raw = storage.getItem(PHOTO_SHELF_HANDLED_KEY);
    const parsed: unknown = raw === null ? {} : JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
      return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (e): e is [string, number] =>
          typeof e[1] === "number" && Number.isFinite(e[1]),
      ),
    );
  } catch {
    return {};
  }
}

export function saveHandledMarks(
  storage: StoragePart | null,
  marks: HandledMarks,
): void {
  try {
    storage?.setItem(PHOTO_SHELF_HANDLED_KEY, JSON.stringify(marks));
  } catch {
    // A full or blocked storage only costs the mark across a restart.
  }
}
