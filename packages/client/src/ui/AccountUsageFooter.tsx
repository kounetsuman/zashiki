import {
  DEFAULT_FOOTER_THRESHOLDS,
  type FooterThresholds,
  type UsageLimit,
  type UsageLimits,
} from "@zashiki/shared";
import { useTranslation } from "react-i18next";

import {
  FIVE_HOUR_WINDOW_MS,
  fmtResetClock,
  fmtResetCountdown,
  fmtWeekResetCountdown,
  usageFreshness,
  usageSeverity,
  WEEK_WINDOW_MS,
} from "../session/status-footer.js";
import { StatusCell } from "./StatusCell.js";
import { Tooltip } from "./Tooltip.js";
import { useNow } from "./useNow.js";

export interface AccountUsageFooterProps {
  /**
   * The server-reconciled account-wide usage reading (pre-corrected by clampFiveHourWhenLimited);
   * null until the statusLine bridge reports any.
   */
  limits: UsageLimits | null;
  /** Whether the account-usage bridge is opted in. When off, only the (clickable) icon is shown. */
  enabled: boolean;
  /** Open the opt-in modal (used only while opted out). */
  onRequestEnable(): void;
  /** Configured usage-percent severity thresholds. Defaults to the built-in bands (isolated tests). */
  thresholds?: FooterThresholds["usagePercent"];
}

/**
 * Claude Code account usage — the current 5-hour session and the current week — pinned to the left of
 * the global status-bar, independent of the active tab. While opted out, only the gauge icon shows,
 * clickable to open the opt-in modal. While opted in, each window with a reading shows the used percent
 * with the time left until its reset, over a meter of the used percent; a window without one is hidden.
 */
export function AccountUsageFooter({
  limits,
  enabled,
  onRequestEnable,
  thresholds = DEFAULT_FOOTER_THRESHOLDS.usagePercent,
}: AccountUsageFooterProps) {
  const { t } = useTranslation();
  const now = useNow(1_000);

  if (!enabled) {
    return (
      <button
        type="button"
        className="account-usage account-usage-disabled"
        title={t("footer.account.enableTitle")}
        aria-label={t("footer.account.enableTitle")}
        onClick={onRequestEnable}
      >
        <span className="material-symbols-outlined ss-icon" aria-hidden="true">
          speed
        </span>
      </button>
    );
  }

  if (limits?.fiveHour === undefined && limits?.week === undefined) {
    return null;
  }

  const cell = (
    limit: UsageLimit | undefined,
    label: string,
    title: string,
    windowMs: number,
    fmtCountdown: (ms: number) => string = fmtResetCountdown,
  ) => {
    if (limit === undefined) return null;
    const severity = usageSeverity(limit.usedPercent, thresholds);
    const freshness = usageFreshness(limit, limits?.capturedAt, now);
    const stale = freshness !== "live";
    const remainingMs =
      limit.resetsAt !== undefined ? limit.resetsAt - now : undefined;
    const value =
      freshness === "expired"
        ? t("footer.status.percentStale", { percent: limit.usedPercent })
        : remainingMs !== undefined
          ? t("footer.status.percentRemaining", {
              percent: limit.usedPercent,
              time: fmtCountdown(remainingMs),
            })
          : `${limit.usedPercent}%`;
    const widest = t("footer.status.percentRemaining", {
      percent: 100,
      time: fmtCountdown(windowMs),
    });
    const resetNote =
      freshness !== "expired" && limit.resetsAt !== undefined
        ? ` · ${t("footer.account.resetsAt", {
            time: fmtResetClock(limit.resetsAt, { now }),
          })}`
        : "";
    const staleNote =
      stale && limits?.capturedAt !== undefined
        ? ` · ${t("footer.account.lastUpdated", {
            time: fmtResetClock(limits.capturedAt, { now }),
          })}`
        : "";
    const tooltip = `${title}${resetNote}${staleNote}`;
    return (
      <Tooltip className="ss-group" label={tooltip}>
        <span
          className={
            stale
              ? "account-usage-cell account-usage-stale"
              : "account-usage-cell"
          }
        >
          <StatusCell
            value={
              <span className="account-usage-value">
                <span className="account-usage-value-sizer" aria-hidden="true">
                  {widest}
                </span>
                <span className="account-usage-value-live">{value}</span>
              </span>
            }
            caption={label}
            captionFirst
            severity={severity}
          />
          <span className="account-usage-meter" aria-hidden="true">
            <span
              className={
                severity
                  ? `account-usage-meter-fill ss-${severity}`
                  : "account-usage-meter-fill"
              }
              style={{
                width: `${Math.max(0, Math.min(100, limit.usedPercent))}%`,
              }}
            />
          </span>
        </span>
      </Tooltip>
    );
  };

  return (
    <span className="account-usage">
      {cell(
        limits?.fiveHour,
        t("footer.account.session"),
        t("footer.account.sessionTitle"),
        FIVE_HOUR_WINDOW_MS,
      )}
      {cell(
        limits?.week,
        t("footer.account.week"),
        t("footer.account.weekTitle"),
        WEEK_WINDOW_MS,
        fmtWeekResetCountdown,
      )}
    </span>
  );
}
