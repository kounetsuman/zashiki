import type React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** How long an accordion open or close takes. */
export const MOTION_MS = 120;

/** Hands the duration to the stylesheet so the CSS animation and the unmount timer agree. */
export const MOTION_STYLE = {
  "--motion-ms": `${MOTION_MS}ms`,
} as React.CSSProperties;

/** entering → shown while open, exiting → gone while closed; the motion runs in the two -ing states. */
export type Presence = "entering" | "shown" | "exiting" | "gone";

export function initialPresence(open: boolean, appear: boolean): Presence {
  if (!open) return "gone";
  return appear ? "entering" : "shown";
}

export function presenceOnToggle(current: Presence, open: boolean): Presence {
  if (open) return current === "shown" ? "shown" : "entering";
  return current === "gone" ? "gone" : "exiting";
}

export function presenceSettled(current: Presence): Presence {
  if (current === "entering") return "shown";
  if (current === "exiting") return "gone";
  return current;
}

/**
 * Keeps closed content mounted for one motion so it can animate away. `appear` plays the open
 * motion on mount; otherwise content that starts open shows at once.
 */
export function usePresence(open: boolean, appear = false): Presence {
  const [phase, setPhase] = useState(() => initialPresence(open, appear));
  useLayoutEffect(() => {
    setPhase((p) => presenceOnToggle(p, open));
  }, [open]);
  useEffect(() => {
    if (phase !== "entering" && phase !== "exiting") return;
    const timer = setTimeout(() => setPhase(presenceSettled), MOTION_MS);
    return () => clearTimeout(timer);
  }, [phase]);
  return phase;
}

/** The `data-motion` value for an element in this phase (absent when it is not moving). */
export function motionAttr(
  phase: Presence,
): "entering" | "exiting" | undefined {
  return phase === "entering" || phase === "exiting" ? phase : undefined;
}

export function newlyListed(
  seen: ReadonlySet<string> | null,
  ids: readonly string[],
): Set<string> {
  if (seen === null) return new Set();
  return new Set(ids.filter((id) => !seen.has(id)));
}

/**
 * The ids that joined the list since the last render. Until `listed` (the first list has come in)
 * nothing counts as new, so rows restored at startup do not play the open motion.
 */
export function useNewlyListed(
  ids: readonly string[],
  listed: boolean,
): ReadonlySet<string> {
  const seen = useRef<Set<string> | null>(null);
  const fresh = newlyListed(seen.current, ids);
  useEffect(() => {
    if (seen.current === null && !listed) return;
    seen.current = new Set([...(seen.current ?? []), ...ids]);
  });
  return fresh;
}
