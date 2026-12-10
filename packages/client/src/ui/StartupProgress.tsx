import type { StartupStep } from "@zashiki/shared";
import type React from "react";
import { useState } from "react";
import { MOTION_STYLE, motionAttr, usePresence } from "./motion.js";

export const STARTUP_STEPS: readonly StartupStep[] = [
  "shell",
  "claude",
  "connect",
];

/** The step to draw: the current one, or while fading out, the last one there was. */
function useShownStep(step: StartupStep | undefined): StartupStep | undefined {
  const [last, setLast] = useState(step);
  if (step !== undefined && step !== last) setLast(step);
  return step ?? last;
}

/** A thin line under a starting row's title that grows a third per step and fades out when ready. */
export function StartupLine({ step }: { step: StartupStep | undefined }) {
  const phase = usePresence(step !== undefined, true);
  const shown = useShownStep(step);
  if (phase === "gone" || shown === undefined) return null;
  return (
    <span
      className="startup-line"
      aria-hidden="true"
      data-motion={motionAttr(phase)}
      style={
        {
          ...MOTION_STYLE,
          "--startup-thirds": String(STARTUP_STEPS.indexOf(shown) + 1),
        } as React.CSSProperties
      }
    />
  );
}
