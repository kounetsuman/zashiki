import type { StartupStep } from "@zashiki/shared";
import type React from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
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

type StepStatus = "done" | "active" | "pending";

function statusOf(index: number, current: number): StepStatus {
  if (index < current) return "done";
  return index === current ? "active" : "pending";
}

const STATUS_GLYPHS: Record<StepStatus, string> = {
  done: "check",
  active: "progress_activity",
  pending: "",
};

/**
 * A card over the shown terminal listing the startup steps while it starts. The terminal stays
 * mounted underneath, and the card fades away when the step goes absent, whether the start
 * succeeded or failed, so an error on the terminal is left in view. Each terminal gets its own card,
 * so switching terminals never plays one terminal's card away over another.
 */
export function StartupCard({
  cockpitTerminalId,
  step,
}: {
  cockpitTerminalId: string;
  step: StartupStep | undefined;
}) {
  return <TerminalStartupCard key={cockpitTerminalId} step={step} />;
}

function TerminalStartupCard({ step }: { step: StartupStep | undefined }) {
  const { t } = useTranslation();
  const phase = usePresence(step !== undefined, true);
  const shown = useShownStep(step);
  if (phase === "gone" || shown === undefined) return null;
  const current = STARTUP_STEPS.indexOf(shown);
  return (
    <div
      className="startup-card-backdrop"
      data-motion={motionAttr(phase)}
      style={MOTION_STYLE}
    >
      <div
        className="startup-card"
        role="status"
        aria-label={t("terminal.startup.title")}
      >
        {STARTUP_STEPS.map((s, index) => {
          const status = statusOf(index, current);
          return (
            <div key={s} className="startup-card-step" data-status={status}>
              <span
                className="material-symbols-outlined startup-card-mark"
                aria-hidden="true"
              >
                {STATUS_GLYPHS[status]}
              </span>
              <span className="startup-card-label">
                {t(`terminal.startup.${s}`)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
