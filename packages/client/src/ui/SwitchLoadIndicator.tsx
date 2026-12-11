import { useEffect, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LONG_LOAD_MS, SLOW_LOAD_MS } from "../lib/switch-preview.js";
import type { LoadWait } from "./useSwitchPreview.js";

const TICK_MS = 100;

/**
 * Once a hand-over to the live terminal has run past `SLOW_LOAD_MS`, dims the terminal and says in a
 * card what is being waited for and for how long. Input is dropped meanwhile, so the scrim also takes
 * the pointer, keeping focus in the terminal; `onShownChange` says when it is on screen.
 */
export function SwitchLoadIndicator({
  wait,
  onShownChange,
}: {
  wait: LoadWait | null;
  onShownChange?(shown: boolean): void;
}) {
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

  const elapsedMs = wait === null ? 0 : now - wait.since;
  const shown = wait !== null && elapsedMs >= SLOW_LOAD_MS;

  useLayoutEffect(() => {
    onShownChange?.(shown);
  }, [shown, onShownChange]);
  useLayoutEffect(() => () => onShownChange?.(false), [onShownChange]);

  if (!shown) return null;
  return (
    <div
      className="switch-load"
      role="status"
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="switch-load-card">
        <span className="switch-load-spinner" aria-hidden="true" />
        <div className="switch-load-title">
          {t(`terminal.switchLoad.${wait.kind}`)}
        </div>
        <div className="switch-load-hint">
          {t(
            wait.kind === "live"
              ? "terminal.switchLoad.blockedUntilConnected"
              : "terminal.switchLoad.blockedUntilLoaded",
          )}
        </div>
        <div className="switch-load-elapsed">
          {(elapsedMs / 1000).toFixed(1)}s
        </div>
        {elapsedMs >= LONG_LOAD_MS && (
          <div className="switch-load-hint">
            {t("terminal.switchLoad.takingLong")}
          </div>
        )}
      </div>
    </div>
  );
}
