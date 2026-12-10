import { useCallback, useRef, useState } from "react";
import { type Presence, usePresence } from "./motion.js";
import {
  loadSelectedView,
  saveSelectedView,
  toggledLeftAreaView,
  type ViewId,
} from "./views.js";

type StoragePart = Pick<Storage, "getItem" | "setItem">;

export interface ViewSelection {
  /** The switchable view currently shown in the side column (null = none, list full-height). */
  selectedView: ViewId | null;
  handleSelectView(id: ViewId): void;
  /** Cmd+B — closes the shown view, or reopens the last one opened in this app session. */
  toggleLeftArea(): void;
}

/** Owns which side view is shown. Reselecting the shown view closes it. */
export function useViewSelection(storage: StoragePart | null): ViewSelection {
  const [selectedView, setSelectedView] = useState(() =>
    loadSelectedView(storage),
  );
  const lastOpenedRef = useRef<ViewId | null>(selectedView);

  const show = useCallback(
    (next: ViewId | null): void => {
      if (next !== null) lastOpenedRef.current = next;
      setSelectedView(next);
      saveSelectedView(storage, next);
    },
    [storage],
  );

  const handleSelectView = useCallback(
    (id: ViewId): void => show(selectedView === id ? null : id),
    [show, selectedView],
  );

  const toggleLeftArea = useCallback(
    (): void => show(toggledLeftAreaView(selectedView, lastOpenedRef.current)),
    [show, selectedView],
  );

  return { selectedView, handleSelectView, toggleLeftArea };
}

/**
 * Whether the left area is showing, and which view to draw in it. While it slides shut the view
 * that was open stays drawn, since the selection is already null by then.
 */
export function useLeftAreaPresence(selectedView: ViewId | null): {
  phase: Presence;
  view: ViewId | null;
} {
  const phase = usePresence(selectedView !== null);
  const lastView = useRef(selectedView);
  if (selectedView !== null) lastView.current = selectedView;
  return { phase, view: selectedView ?? lastView.current };
}
