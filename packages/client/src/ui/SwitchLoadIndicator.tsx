import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { SLOW_LOAD_MS } from "../lib/switch-preview.js";
import type { LoadWait } from "./useSwitchPreview.js";

const SPINNER_FRAMES = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
const TICK_MS = 80;
const PLACEHOLDER_ROWS = ["first", "second", "third"] as const;

/**
 * A terminal-styled line counting how long a hand-over to the live terminal has been running, shown
 * once it passes `SLOW_LOAD_MS`: above the cached screen for earlier history, below it otherwise.
 * Waiting for history or output adds pulsing rows where it will appear.
 */
export function SwitchLoadIndicator({ wait }: { wait: LoadWait | null }) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (wait === null) return;
    const tick = (): void => setNow(Date.now());
    tick();
    let interval: ReturnType<typeof setInterval> | null = null;
    const start = setTimeout(
      () => {
        tick();
        interval = setInterval(tick, TICK_MS);
      },
      Math.max(0, wait.since + SLOW_LOAD_MS - Date.now()),
    );
    return () => {
      clearTimeout(start);
      if (interval !== null) clearInterval(interval);
    };
  }, [wait]);

  if (wait === null) return null;
  const elapsedMs = now - wait.since;
  if (elapsedMs < SLOW_LOAD_MS) return null;
  const frame =
    SPINNER_FRAMES[Math.floor(elapsedMs / TICK_MS) % SPINNER_FRAMES.length];
  const placeholders =
    wait.kind === "live"
      ? null
      : PLACEHOLDER_ROWS.map((row) => (
          <div key={row} className="switch-load-placeholder" />
        ));
  return (
    <div
      className={`switch-load switch-load--${wait.kind === "earlier" ? "top" : "bottom"}`}
      role="status"
    >
      {wait.kind === "earlier" ? null : placeholders}
      <div className="switch-load-line">
        <span className="switch-load-spinner" aria-hidden="true">
          {frame}
        </span>{" "}
        {t(`terminal.switchLoad.${wait.kind}`)}{" "}
        <span className="switch-load-elapsed">
          {(elapsedMs / 1000).toFixed(1)}s
        </span>
      </div>
      {wait.kind === "earlier" ? placeholders : null}
    </div>
  );
}
