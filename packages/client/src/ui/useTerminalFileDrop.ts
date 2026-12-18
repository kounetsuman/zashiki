import { droppedFilePaths, photoPasteInput } from "@zashiki/shared";
import { type DragEvent, useCallback, useRef } from "react";

import type { PhotosApi } from "../api/photos.js";
import { droppedFiles } from "../viewer/dropped-file.js";

export interface TerminalFileDropOptions {
  api: PhotosApi | undefined;
  /** The Cockpit Terminal the main window shows, or null when it shows none to paste into. */
  target: string | null;
  /** The paths of the files last dragged on the Mac; undefined where they cannot be had (a browser). */
  draggedPaths: (() => Promise<string[]>) | undefined;
  /** Writes into the shown Cockpit Terminal the way keystrokes are sent; false when it is not attached. */
  write(data: string): boolean;
  onPasted?(): void;
  onFailed(error: unknown): void;
}

/**
 * Pastes files dropped from Finder on the shown Cockpit Terminal into its prompt as one bracketed
 * paste, in the order they were dragged, without Enter: HEIC/HEIF as a converted JPEG, any other file
 * by its path. Where it cannot paste, the drop is left to the window, which opens the files in the Viewer.
 */
export function useTerminalFileDrop({
  api,
  target,
  draggedPaths,
  write,
  onPasted,
  onFailed,
}: TerminalFileDropOptions): (e: DragEvent) => void {
  const targetRef = useRef(target);
  targetRef.current = target;

  return useCallback(
    (e: DragEvent): void => {
      if (api === undefined || target === null || draggedPaths === undefined)
        return;
      const names = droppedFiles(e.dataTransfer).map((f) => f.name);
      if (names.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const pasteInto = target;
      void (async () => {
        const paths = droppedFilePaths(names, await draggedPaths());
        if (paths === null)
          throw new Error("the dropped files' paths are unknown");
        const input = photoPasteInput(await api.prepareDropped(paths));
        if (input === null) throw new Error("unsafe dropped file path");
        if (targetRef.current !== pasteInto || !write(input))
          throw new Error("the terminal changed or is not attached");
        onPasted?.();
      })().catch(onFailed);
    },
    [api, target, draggedPaths, write, onPasted, onFailed],
  );
}
