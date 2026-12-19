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
  /** Whether the shown Cockpit Terminal is attached, so a write can reach it. */
  attached(): boolean;
  /** Writes into the shown Cockpit Terminal the way keystrokes are sent; false when it is not attached. */
  write(data: string): boolean;
  /** Opens the files in the Viewer, as a drop elsewhere in the window does. */
  openInViewer(files: readonly File[]): void;
  onPasted?(): void;
  /** How many dropped items were left out for not being files (folders, packages). */
  onSkipped(count: number): void;
  onFailed(error: unknown): void;
}

/**
 * Pastes files dropped from Finder on the shown Cockpit Terminal into its prompt as one bracketed
 * paste, in the order they were dragged, without Enter: HEIC/HEIF as a converted JPEG, any other file
 * by its path; folders and packages are left out and counted. Where it cannot paste, the drop is left to the window, which opens the files in the Viewer;
 * files the Mac gives no paths for (such as photos dragged from Photos or Mail) open in the Viewer too.
 */
export function useTerminalFileDrop({
  api,
  target,
  draggedPaths,
  attached,
  write,
  openInViewer,
  onPasted,
  onSkipped,
  onFailed,
}: TerminalFileDropOptions): (e: DragEvent) => void {
  const targetRef = useRef(target);
  targetRef.current = target;

  return useCallback(
    (e: DragEvent): void => {
      if (
        api === undefined ||
        target === null ||
        draggedPaths === undefined ||
        !attached()
      )
        return;
      const files = droppedFiles(e.dataTransfer);
      if (files.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const pasteInto = target;
      void (async () => {
        const names = files.map((f) => f.name);
        const paths = droppedFilePaths(names, await draggedPaths());
        if (paths === null) {
          openInViewer(files);
          return;
        }
        const prepared = await api.prepareDropped(paths);
        if (prepared.skipped > 0) onSkipped(prepared.skipped);
        if (prepared.paths.length === 0) return;
        const input = photoPasteInput(prepared.paths);
        if (input === null) throw new Error("unsafe dropped file path");
        if (targetRef.current !== pasteInto || !write(input))
          throw new Error("the terminal changed or is not attached");
        onPasted?.();
      })().catch(onFailed);
    },
    [
      api,
      target,
      draggedPaths,
      attached,
      write,
      openInViewer,
      onPasted,
      onSkipped,
      onFailed,
    ],
  );
}
