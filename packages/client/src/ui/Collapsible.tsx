import type React from "react";
import { MOTION_STYLE, motionAttr, usePresence } from "./motion.js";

/** Grows its children open from zero height and shrinks them away before unmounting. */
export function Collapsible({
  open,
  appear = false,
  children,
}: {
  open: boolean;
  appear?: boolean;
  children: React.ReactNode;
}) {
  const phase = usePresence(open, appear);
  if (phase === "gone") return null;
  return (
    <div
      className="collapsible"
      data-motion={motionAttr(phase)}
      style={MOTION_STYLE}
      inert={phase === "exiting"}
    >
      <div className="collapsible-inner">{children}</div>
    </div>
  );
}
