import {
  EMPTY_PHOTO_SHELF_SELECTION,
  newestPhotoArrival,
  newPhotos,
  type PhotoEntry,
  type PhotoShelfSelection,
  photoPasteInput,
  reconcilePhotoSelection,
  type ServerMessage,
  togglePhotoSelection,
} from "@zashiki/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PhotosApi } from "../api/photos.js";
import {
  type HandledMarks,
  loadHandledMarks,
  saveHandledMarks,
} from "../lib/photo-shelf-handled.js";

type StoragePart = Pick<Storage, "getItem" | "setItem">;

export interface PhotoShelf {
  shown: boolean;
  folder: string;
  photos: readonly PhotoEntry[];
  /** How many images arrived since the last Paste or Ignore. */
  arrivedCount: number;
  selection: PhotoShelfSelection;
  pasting: boolean;
  failed: boolean;
  toggle(name: string): void;
  paste(): void;
  ignore(): void;
}

export interface PhotoShelfOptions {
  control: { onMessage(fn: (m: ServerMessage) => void): () => void };
  api: PhotosApi | undefined;
  storage: StoragePart | null;
  /** Whether the main window shows a Cockpit Terminal the bar can paste into. */
  enabled: boolean;
  /** Writes into the shown Cockpit Terminal, the way keystrokes are sent. */
  write(data: string): void;
  onPasted?(): void;
}

/** Cmd+Shift+V, the bar's paste key. */
export function isPhotoPasteShortcut(
  e: Pick<
    KeyboardEvent,
    | "key"
    | "code"
    | "metaKey"
    | "ctrlKey"
    | "altKey"
    | "shiftKey"
    | "isComposing"
  >,
): boolean {
  return (
    !e.isComposing &&
    (e.key === "v" || e.key === "V" || e.code === "KeyV") &&
    e.metaKey &&
    e.shiftKey &&
    !e.ctrlKey &&
    !e.altKey
  );
}

/**
 * The bar above the prompt that offers the images that arrived last in the watched folder. It shows
 * while an image arrived after the latest one handled (pasted or ignored); that mark is kept per
 * folder in localStorage, and a folder seen for the first time takes its latest arrival as handled.
 */
export function usePhotoShelf({
  control,
  api,
  storage,
  enabled,
  write,
  onPasted,
}: PhotoShelfOptions): PhotoShelf {
  const [listing, setListing] = useState<{
    folder: string;
    photos: PhotoEntry[];
  } | null>(null);
  const [marks, setMarks] = useState<HandledMarks>(() =>
    loadHandledMarks(storage),
  );
  const [selection, setSelection] = useState<PhotoShelfSelection>(
    EMPTY_PHOTO_SHELF_SELECTION,
  );
  const [pasting, setPasting] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(
    () =>
      control.onMessage((m) => {
        if (m.t === "photos.sync")
          setListing({ folder: m.folder, photos: m.photos });
      }),
    [control],
  );

  const folder = listing?.folder ?? "";
  const photos = listing?.photos ?? [];
  const handled = listing === null ? undefined : marks[listing.folder];

  const setHandled = useCallback(
    (forFolder: string, arrivedMs: number): void => {
      setMarks((prev) => {
        const next = { ...prev, [forFolder]: arrivedMs };
        saveHandledMarks(storage, next);
        return next;
      });
    },
    [storage],
  );

  useEffect(() => {
    if (listing !== null && handled === undefined)
      setHandled(listing.folder, newestPhotoArrival(listing.photos));
  }, [listing, handled, setHandled]);

  useEffect(() => {
    if (handled === undefined) return;
    setSelection((prev) => reconcilePhotoSelection(prev, photos, handled));
  }, [photos, handled]);

  const arrivedCount = useMemo(
    () => (handled === undefined ? 0 : newPhotos(photos, handled).length),
    [photos, handled],
  );
  const shown = enabled && api !== undefined && arrivedCount > 0;

  const markHandled = useCallback(
    (forFolder: string, arrivedMs: number): void => {
      setHandled(forFolder, arrivedMs);
      setSelection(EMPTY_PHOTO_SHELF_SELECTION);
      setFailed(false);
    },
    [setHandled],
  );

  const ignore = useCallback((): void => {
    markHandled(folder, Math.max(handled ?? 0, newestPhotoArrival(photos)));
  }, [markHandled, folder, handled, photos]);

  const paste = useCallback((): void => {
    if (api === undefined || pasting || selection.selected.length === 0) return;
    const mark = Math.max(handled ?? 0, newestPhotoArrival(photos));
    const forFolder = folder;
    setPasting(true);
    setFailed(false);
    api
      .prepare(selection.selected)
      .then((paths) => {
        const input = photoPasteInput(paths);
        if (input === null) throw new Error("unsafe photo path");
        write(input);
        markHandled(forFolder, mark);
        onPasted?.();
      })
      .catch(() => setFailed(true))
      .finally(() => setPasting(false));
  }, [
    api,
    pasting,
    selection,
    handled,
    photos,
    folder,
    write,
    markHandled,
    onPasted,
  ]);

  const pasteRef = useRef(paste);
  pasteRef.current = paste;
  useEffect(() => {
    if (!shown) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.type !== "keydown" || !isPhotoPasteShortcut(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) pasteRef.current();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () =>
      window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [shown]);

  const toggle = useCallback((name: string): void => {
    setSelection((prev) => togglePhotoSelection(prev, name));
  }, []);

  return {
    shown,
    folder,
    photos,
    arrivedCount,
    selection,
    pasting,
    failed,
    toggle,
    paste,
    ignore,
  };
}
