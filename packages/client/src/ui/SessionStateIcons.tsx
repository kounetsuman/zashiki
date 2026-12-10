import type {
  CockpitTerminalInfo,
  CockpitTerminalState,
} from "@zashiki/shared";
import { useTranslation } from "react-i18next";

// Material Symbols Outlined ligature names (the font is loaded in main.tsx; shared with the footer).
const STATE_ICONS: Record<CockpitTerminalState, string> = {
  waiting_input: "add_alert",
  running: "progress_activity",
  running_bg_agent: "progress_activity",
  idle: "check",
  watching: "visibility",
  no_claude: "terminal_2",
  exited: "power_off",
  starting: "pending",
  unknown: "help",
};

const FRESH_ICON = "start";

// A Claude Code menu/overlay (/usage, /status, /login, …) being open replaces the state glyph with this gear.
const MENU_ICON = "settings";

// An idle session whose latest turn ended on an API error shows this instead of the completion check.
const API_ERROR_ICON = "cloud_off";

// Activity-chip glyphs. These sit beside the state glyph as chips, not overlaid on it.
export const BG_AGENT_GLYPH = "robot_2";
const SHELL_GLYPH = "terminal";
const MONITOR_GLYPH = "monitor_heart";
const VITEST_GLYPH = "science";

// Reaching the usage limit overlays this top-right badge on the state glyph. Orthogonal to the state.
const LIMIT_BADGE = "error";

/** Lifecycle-state glyph; a Claude Code menu overrides it with a gear, a terminal starting up spins, and an API error overrides an idle one, background activity lives in ActivityChips, only the limit badge stays overlaid. */
export function StateIcon({
  session,
  fresh,
}: {
  session: CockpitTerminalInfo;
  fresh: boolean;
}) {
  const { t } = useTranslation();
  const menuOpen = session.menuOpen === true;
  const apiError =
    !menuOpen && session.apiError === true && session.state === "idle";
  const exited = session.state === "exited";
  const startingUp = !menuOpen && session.startupStep !== undefined;
  const stateClass = menuOpen
    ? "menu"
    : startingUp
      ? "running"
      : apiError
        ? "api_error"
        : fresh
          ? "fresh"
          : session.state;
  const glyph = menuOpen
    ? MENU_ICON
    : startingUp
      ? STATE_ICONS.running
      : apiError
        ? API_ERROR_ICON
        : fresh
          ? FRESH_ICON
          : STATE_ICONS[session.state];
  const showLimited = session.limited === true;
  return (
    <span
      className={`state state-stack state-${stateClass}`}
      aria-hidden="true"
    >
      <span
        className={`material-symbols-outlined state-stack-glyph state-${stateClass}`}
        title={
          menuOpen
            ? t("sessionList.menuOpen")
            : apiError
              ? t("sessionList.apiError")
              : exited
                ? t("sessionList.exited")
                : undefined
        }
      >
        {glyph}
      </span>
      {showLimited && (
        <span
          className="material-symbols-outlined state-stack-glyph state-limited-badge"
          title={t("sessionList.limitReached")}
        >
          {LIMIT_BADGE}
        </span>
      )}
    </span>
  );
}

/** Concurrent background activity as chips: agent follows runningSubagents, shell follows shellsRunning, monitor follows monitorsRunning, vitest follows vitestRunning; all are orthogonal attributes, so a session that also reads as running does not hide any. */
export function ActivityChips({
  session,
  shellStalled = false,
}: {
  session: CockpitTerminalInfo;
  shellStalled?: boolean;
}) {
  const { t } = useTranslation();
  const agentCount = session.runningSubagents ?? 0;
  const showAgent = agentCount > 0;
  const shellCount = session.shellsRunning ?? 0;
  const monitorCount = session.monitorsRunning ?? 0;
  const vitestCount = session.vitestRunning ?? 0;
  return (
    <>
      {showAgent && (
        <span
          className="session-activity session-activity-agent"
          title={t("sessionList.subagentCountTitle")}
        >
          <span className="material-symbols-outlined session-activity-glyph">
            {BG_AGENT_GLYPH}
          </span>
          {agentCount}
        </span>
      )}
      {shellCount > 0 && (
        <span
          className={`session-activity session-activity-shell${shellStalled ? " session-activity-stalled" : ""}`}
          title={t(
            shellStalled
              ? "sessionList.shellStalledTitle"
              : "sessionList.shellCountTitle",
          )}
        >
          <span className="material-symbols-outlined session-activity-glyph">
            {SHELL_GLYPH}
          </span>
          {shellCount}
        </span>
      )}
      {monitorCount > 0 && (
        <span
          className="session-activity session-activity-monitor"
          title={t("sessionList.monitorCountTitle")}
        >
          <span className="material-symbols-outlined session-activity-glyph">
            {MONITOR_GLYPH}
          </span>
          {monitorCount}
        </span>
      )}
      {vitestCount > 0 && (
        <span
          className="session-activity session-activity-vitest"
          title={t("sessionList.vitestCountTitle")}
        >
          <span className="material-symbols-outlined session-activity-glyph">
            {VITEST_GLYPH}
          </span>
          {vitestCount}
        </span>
      )}
    </>
  );
}
