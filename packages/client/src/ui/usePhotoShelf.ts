import {
  clearPhotoSelection,
  EMPTY_PHOTO_SHELF_SELECTION,
  handledPhotoNames,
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
  type HandledNames,
  loadHandledMarks,
  loadHandledNames,
  saveHandledMarks,
  saveHandledNames,
} from "../lib/photo-shelf-handled.js";

type StoragePart = Pick<Storage, "getItem" | "setItem">;

export interface PhotoShelf {
  shown: boolean;
  folder: string;
  photos: readonly PhotoEntry[];
  /** How many images arrived since the last Paste or Ignore. */
  arrivedCount: number;
  selection: PhotoShelfSelection;
  /** Whether Cmd+Shift+V opened the bar by hand (it stays until Paste or Ignore). */
  opened: boolean;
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
  /** The Cockpit Terminal the main window shows, or null when it shows none the bar can paste into. */
  target: string | null;
  /** Writes into the shown Cockpit Terminal the way keystrokes are sent; false when it is not attached. */
  write(data: string): boolean;
  onPasted?(): void;
}

/** Cmd+Shift+V: opens the bar while it is hidden and pastes while it is shown. */
export function isPhotoPasteShortcut(
  e: Pick<
    KeyboardEvent,
    "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing"
  >,
): boolean {
  return (
    !e.isComposing &&
    (e.key === "v" || e.key === "V") &&
    e.metaKey &&
    e.shiftKey &&
    !e.ctrlKey &&
    !e.altKey
  );
}

/**
 * Whether Cmd+Shift+V may open or paste the bar with keyboard focus on `focused`: not while typing in
 * a field (other than the terminal's own input) or working in a dialog.
 */
export function photoShortcutAllowedFrom(focused: Element | null): boolean {
  if (focused === null || focused === focused.ownerDocument.body) return true;
  if (focused.closest('dialog, [role="dialog"], [aria-modal="true"]') !== null)
    return false;
  if (focused.closest(".xterm") !== null) return true;
  return !focused.matches(
    'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [contenteditable]:not([contenteditable="false"]) *',
  );
}

/**
 * The bar above the prompt that offers the images that arrived last in the watched folder. It shows
 * while an image arrived after the latest one handled (pasted or ignored); that mark is kept per
 * folder in localStorage, and a folder seen for the first time takes its latest arrival as handled.
 * Cmd+Shift+V also opens it by hand with nothing selected, for images that were already there.
 */
export function usePhotoShelf({
  control,
  api,
  storage,
  target,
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
  const [namesByFolder, setNamesByFolder] = useState<HandledNames>(() =>
    loadHandledNames(storage),
  );
  const [selection, setSelection] = useState<PhotoShelfSelection>(
    EMPTY_PHOTO_SHELF_SELECTION,
  );
  const [pasting, setPasting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState(false);

  useEffect(
    () =>
      control.onMessage((m) => {
        if (m.t === "photos.sync" && m.folder !== "")
          setListing({ folder: m.folder, photos: m.photos });
      }),
    [control],
  );

  const folder = listing?.folder ?? "";
  const photos = listing?.photos ?? [];
  const handled = listing === null ? undefined : marks[listing.folder];
  const handledNames = useMemo(
    () => (listing === null ? [] : (namesByFolder[listing.folder] ?? [])),
    [listing, namesByFolder],
  );

  const setNames = useCallback(
    (forFolder: string, names: string[]): void => {
      setNamesByFolder((prev) => {
        const next = { ...prev, [forFolder]: names };
        saveHandledNames(storage, next);
        return next;
      });
    },
    [storage],
  );

  useEffect(() => {
    if (listing === null) return;
    const kept = handledPhotoNames(
      listing.photos.map((p) => ({ ...p, arrived: false })),
      handledNames,
    );
    if (kept.length !== handledNames.length) setNames(listing.folder, kept);
  }, [listing, handledNames, setNames]);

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
    setSelection((prev) =>
      reconcilePhotoSelection(prev, photos, handled, handledNames),
    );
  }, [photos, handled, handledNames]);

  const arrivedNames = useMemo(
    () =>
      handled === undefined
        ? []
        : newPhotos(photos, handled, handledNames).map((p) => p.name),
    [photos, handled, handledNames],
  );
  const arrivedCount = arrivedNames.length;
  const canShow = target !== null && api !== undefined;
  const shown = canShow && (arrivedCount > 0 || (opened && photos.length > 0));
  const targetRef = useRef(target);
  targetRef.current = target;

  /** Counts closes, so a paste that finishes after its bar closed does not mark the next bar failed. */
  const closes = useRef(0);
  const arrivedRef = useRef(arrivedNames);
  arrivedRef.current = arrivedNames;
  const closeOpened = useCallback((): void => {
    closes.current += 1;
    setOpened(false);
    setSelection((prev) => clearPhotoSelection(prev, arrivedRef.current));
    setFailed(false);
  }, []);

  const shownFor = useRef({ target, folder });
  useEffect(() => {
    const before = shownFor.current;
    shownFor.current = { target, folder };
    const moved = before.target !== target || before.folder !== folder;
    if (opened && (moved || photos.length === 0)) closeOpened();
  }, [target, folder, photos, opened, closeOpened]);

  const markHandled = useCallback(
    (forFolder: string, arrivedMs: number, names: string[]): void => {
      setHandled(forFolder, arrivedMs);
      setNames(forFolder, names);
      closes.current += 1;
      setSelection(EMPTY_PHOTO_SHELF_SELECTION);
      setFailed(false);
      setOpened(false);
    },
    [setHandled, setNames],
  );

  const ignore = useCallback((): void => {
    markHandled(
      folder,
      Math.max(handled ?? 0, newestPhotoArrival(photos)),
      handledPhotoNames(photos, handledNames),
    );
  }, [markHandled, folder, handled, photos, handledNames]);

  const paste = useCallback((): void => {
    if (api === undefined || pasting || selection.selected.length === 0) return;
    const mark = Math.max(handled ?? 0, newestPhotoArrival(photos));
    const names = handledPhotoNames(photos, handledNames);
    const forFolder = folder;
    const pasteInto = target;
    const closesAtStart = closes.current;
    setPasting(true);
    setFailed(false);
    api
      .prepare(selection.selected)
      .then((paths) => {
        const input = photoPasteInput(paths);
        if (input === null) throw new Error("unsafe photo path");
        if (targetRef.current !== pasteInto || !write(input))
          throw new Error("the terminal changed or is not attached");
        markHandled(forFolder, mark, names);
        onPasted?.();
      })
      .catch(() => {
        if (closes.current === closesAtStart) setFailed(true);
      })
      .finally(() => setPasting(false));
  }, [
    api,
    pasting,
    target,
    selection,
    handled,
    handledNames,
    photos,
    folder,
    write,
    markHandled,
    onPasted,
  ]);

  /** False when there is nothing to show, so the key is left to the terminal. */
  const open = useCallback((): boolean => {
    if (photos.length === 0) return false;
    setSelection((prev) => clearPhotoSelection(prev));
    setFailed(false);
    setOpened(true);
    return true;
  }, [photos]);

  const keyRef = useRef({ shown, paste, open });
  keyRef.current = { shown, paste, open };
  useEffect(() => {
    if (!canShow) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (
        e.type !== "keydown" ||
        !isPhotoPasteShortcut(e) ||
        !photoShortcutAllowedFrom(document.activeElement)
      )
        return;
      const key = keyRef.current;
      if (!key.shown && (e.repeat || !key.open())) return;
      e.preventDefault();
      e.stopPropagation();
      if (key.shown && !e.repeat) key.paste();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () =>
      window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [canShow]);

  const toggle = useCallback((name: string): void => {
    setSelection((prev) => togglePhotoSelection(prev, name));
  }, []);

  return {
    shown,
    folder,
    photos,
    arrivedCount,
    selection,
    opened,
    pasting,
    failed,
    toggle,
    paste,
    ignore,
  };
}
