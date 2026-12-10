import { useCallback, useRef, useState } from "react";
import { type Presence, usePresence } from "./motion.js";
import { loadSelectedView, saveSelectedView, type ViewId } from "./views.js";

type StoragePart = Pick<Storage, "getItem" | "setItem">;

export interface ViewSelection {
  /** The switchable view currently shown in the side column (null = none, list full-height). */
  selectedView: ViewId | null;
  handleSelectView(id: ViewId): void;
}

/** Owns which side view is shown. Reselecting the shown view closes it. */
export function useViewSelection(storage: StoragePart | null): ViewSelection {
  const [selectedView, setSelectedView] = useState(() =>
    loadSelectedView(storage),
  );

  const handleSelectView = useCallback(
    (id: ViewId): void => {
      const next = selectedView === id ? null : id;
      setSelectedView(next);
      saveSelectedView(storage, next);
    },
    [storage, selectedView],
  );

  return { selectedView, handleSelectView };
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
