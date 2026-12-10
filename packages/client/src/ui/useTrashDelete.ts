import type { CockpitTerminalInfo } from "@zashiki/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { MOTION_MS } from "./motion.js";
import { ARM_SETTLE_MS } from "./RestartConfirm.js";
import {
  DELETING_GIVE_UP_MS,
  type GoneRow,
  resolveAnchor,
  rowAbove,
  TRASH_ARM_TIMEOUT_MS,
} from "./trash-delete-model.js";

/** idle → armed (red Delete; `settling` while a double-click could still land) → deleting. */
export type TrashState = "idle" | "settling" | "armed" | "deleting";

export interface TrashDelete {
  trashState(cockpitTerminalId: string): TrashState;
  goneRows: GoneRow[];
  pressTrash(cockpitTerminalId: string, orgRows: CockpitTerminalInfo[]): void;
}

/** The class an armed trash button carries; a pointer-down on anything else disarms it. */
export const ARMED_TRASH_CLASS = "session-row-close-armed";

/**
 * Two-click delete for the row trash button. The first click arms it, the second closes the
 * Cockpit Terminal; the row then shows "Deleting…" until it leaves the list, and shrinks away in
 * its place so the rows below follow it up instead of jumping.
 */
export function useTrashDelete(
  cockpitTerminals: CockpitTerminalInfo[],
  onClose: (cockpitTerminalId: string) => void,
): TrashDelete {
  const [armed, setArmed] = useState<{ id: string; settled: boolean } | null>(
    null,
  );
  const [deleting, setDeleting] = useState<ReadonlyMap<string, GoneRow>>(
    new Map(),
  );
  const [goneRows, setGoneRows] = useState<GoneRow[]>([]);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const retiredAnchors = useRef(new Map<string, string | null>());

  const later = useCallback((fn: () => void, ms: number): void => {
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      fn();
    }, ms);
    timers.current.add(timer);
  }, []);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) clearTimeout(timer);
    };
  }, []);

  const armedId = armed?.id ?? null;
  useEffect(() => {
    if (armedId === null) return;
    const disarm = (): void => setArmed(null);
    const settle = setTimeout(
      () => setArmed((a) => (a?.id === armedId ? { ...a, settled: true } : a)),
      ARM_SETTLE_MS,
    );
    const expire = setTimeout(disarm, TRASH_ARM_TIMEOUT_MS);
    const onPointerDown = (e: Event): void => {
      if (
        e.target instanceof Element &&
        e.target.closest(`.${ARMED_TRASH_CLASS}`) !== null
      )
        return;
      disarm();
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape" && !e.defaultPrevented) disarm();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      clearTimeout(settle);
      clearTimeout(expire);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [armedId]);

  useEffect(() => {
    const present = new Set(cockpitTerminals.map((s) => s.cockpitTerminalId));
    if (armedId !== null && !present.has(armedId)) setArmed(null);
    const finished = [...deleting.values()].filter(
      (g) => !present.has(g.cockpitTerminalId),
    );
    if (finished.length === 0) return;
    setDeleting((prev) => {
      const next = new Map(prev);
      for (const g of finished) next.delete(g.cockpitTerminalId);
      return next;
    });
    setGoneRows((prev) => [...prev, ...finished]);
    for (const g of finished)
      later(() => {
        retiredAnchors.current.set(g.cockpitTerminalId, g.afterId);
        setGoneRows((prev) => prev.filter((x) => x !== g));
      }, MOTION_MS);
  }, [cockpitTerminals, deleting, armedId, later]);

  const pressTrash = (
    cockpitTerminalId: string,
    orgRows: CockpitTerminalInfo[],
  ): void => {
    if (armed?.id !== cockpitTerminalId) {
      setArmed({ id: cockpitTerminalId, settled: false });
      return;
    }
    if (!armed.settled) return;
    setArmed(null);
    const row = orgRows.find((s) => s.cockpitTerminalId === cockpitTerminalId);
    if (row === undefined) return;
    const entry: GoneRow = {
      cockpitTerminalId,
      session: row,
      org: row.org,
      afterId: rowAbove(orgRows, cockpitTerminalId),
      index: orgRows.indexOf(row),
    };
    setDeleting((prev) => new Map(prev).set(cockpitTerminalId, entry));
    later(
      () =>
        setDeleting((prev) => {
          if (prev.get(cockpitTerminalId) !== entry) return prev;
          const next = new Map(prev);
          next.delete(cockpitTerminalId);
          return next;
        }),
      DELETING_GIVE_UP_MS,
    );
    onClose(cockpitTerminalId);
  };

  const trashState = (cockpitTerminalId: string): TrashState => {
    if (deleting.has(cockpitTerminalId)) return "deleting";
    if (armed?.id !== cockpitTerminalId) return "idle";
    return armed.settled ? "armed" : "settling";
  };

  return {
    trashState,
    goneRows: goneRows.map((g) => ({
      ...g,
      afterId: resolveAnchor(g.afterId, retiredAnchors.current),
    })),
    pressTrash,
  };
}
