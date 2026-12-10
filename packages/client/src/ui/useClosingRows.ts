import type { CockpitTerminalInfo } from "@zashiki/shared";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MOTION_MS } from "./motion.js";
import { type GoneRow, resolveAnchor, rowAbove } from "./trash-delete-model.js";

/** The rows in `prev` missing from `next`, each anchored below the row that was above it. */
export function leftRows(
  prev: readonly CockpitTerminalInfo[],
  next: readonly CockpitTerminalInfo[],
): GoneRow[] {
  const listed = new Set(next.map((r) => r.cockpitTerminalId));
  return prev
    .filter((r) => !listed.has(r.cockpitTerminalId))
    .map((r) => {
      const orgRows = prev.filter((o) => o.org === r.org);
      return {
        cockpitTerminalId: r.cockpitTerminalId,
        cockpitTerminal: r,
        org: r.org,
        afterId: rowAbove(orgRows, r.cockpitTerminalId),
        index: orgRows.indexOf(r),
      };
    });
}

/**
 * Rows that just left the list, however they were closed, kept for one motion so each shrinks
 * away in its place. Picked up before paint so the rows below never jump up first.
 */
export function useClosingRows(rows: CockpitTerminalInfo[]): GoneRow[] {
  const [closing, setClosing] = useState<GoneRow[]>([]);
  const prevRows = useRef(rows);
  const retiredAnchors = useRef(new Map<string, string | null>());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useLayoutEffect(() => {
    const left = leftRows(prevRows.current, rows);
    prevRows.current = rows;
    if (left.length === 0) return;
    setClosing((prev) => [...prev, ...left]);
    for (const g of left) {
      const timer = setTimeout(() => {
        timers.current.delete(timer);
        retiredAnchors.current.set(g.cockpitTerminalId, g.afterId);
        setClosing((prev) => prev.filter((x) => x !== g));
      }, MOTION_MS);
      timers.current.add(timer);
    }
  }, [rows]);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) clearTimeout(timer);
    };
  }, []);

  return closing.map((g) => ({
    ...g,
    afterId: resolveAnchor(g.afterId, retiredAnchors.current),
  }));
}
