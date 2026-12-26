import type {
  CockpitTerminalInfo,
  CockpitTerminalState,
} from "@zashiki/shared";
import type { ReactNode } from "react";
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
const MCP_TASK_GLYPH = "extension";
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
    <StateGlyph
      stateClass={stateClass}
      glyph={glyph}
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
      {showLimited && <LimitBadge title={t("sessionList.limitReached")} />}
    </StateGlyph>
  );
}

function StateGlyph({
  stateClass,
  glyph,
  title,
  children,
}: {
  stateClass: string;
  glyph: string;
  title?: string;
  children?: ReactNode;
}) {
  return (
    <span
      className={`state state-stack state-${stateClass}`}
      aria-hidden="true"
    >
      <span
        className={`material-symbols-outlined state-stack-glyph state-${stateClass}`}
        title={title}
      >
        {glyph}
      </span>
      {children}
    </span>
  );
}

function LimitBadge({ title }: { title?: string }) {
  return (
    <span
      className="material-symbols-outlined state-stack-glyph state-limited-badge"
      title={title}
    >
      {LIMIT_BADGE}
    </span>
  );
}

type ChipVariant = "agent" | "shell" | "monitor" | "mcp" | "vitest";

function ActivityChip({
  variant,
  glyph,
  stalled = false,
  title,
  children,
}: {
  variant: ChipVariant;
  glyph: string;
  stalled?: boolean;
  title?: string;
  children?: ReactNode;
}) {
  return (
    <span
      className={`session-activity session-activity-${variant}${stalled ? " session-activity-stalled" : ""}`}
      title={title}
    >
      <span className="material-symbols-outlined session-activity-glyph">
        {glyph}
      </span>
      {children}
    </span>
  );
}

/** Concurrent background activity as chips: agent follows runningSubagents, shell follows shellsRunning, monitor follows monitorsRunning, mcp follows mcpTasksRunning, vitest follows vitestRunning; all are orthogonal attributes, so a session that also reads as running does not hide any. */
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
  const mcpTaskCount = session.mcpTasksRunning ?? 0;
  const vitestCount = session.vitestRunning ?? 0;
  return (
    <>
      {showAgent && (
        <ActivityChip
          variant="agent"
          glyph={BG_AGENT_GLYPH}
          title={t("sessionList.subagentCountTitle")}
        >
          {agentCount}
        </ActivityChip>
      )}
      {shellCount > 0 && (
        <ActivityChip
          variant="shell"
          glyph={SHELL_GLYPH}
          stalled={shellStalled}
          title={t(
            shellStalled
              ? "sessionList.shellStalledTitle"
              : "sessionList.shellCountTitle",
          )}
        >
          {shellCount}
        </ActivityChip>
      )}
      {monitorCount > 0 && (
        <ActivityChip
          variant="monitor"
          glyph={MONITOR_GLYPH}
          title={t("sessionList.monitorCountTitle")}
        >
          {monitorCount}
        </ActivityChip>
      )}
      {mcpTaskCount > 0 && (
        <ActivityChip
          variant="mcp"
          glyph={MCP_TASK_GLYPH}
          title={t("sessionList.mcpTaskCountTitle")}
        >
          {mcpTaskCount}
        </ActivityChip>
      )}
      {vitestCount > 0 && (
        <ActivityChip
          variant="vitest"
          glyph={VITEST_GLYPH}
          title={t("sessionList.vitestCountTitle")}
        >
          {vitestCount}
        </ActivityChip>
      )}
    </>
  );
}

type NamedIconDef =
  | { kind: "state"; stateClass: string; glyph: string }
  | { kind: "badge" }
  | { kind: "chip"; variant: ChipVariant; glyph: string; stalled?: boolean };

const stateIcon = (state: CockpitTerminalState): NamedIconDef => ({
  kind: "state",
  stateClass: state,
  glyph: STATE_ICONS[state],
});

/** Every icon the session list can draw, by the name the Help writes as `:icon:<name>:`. */
export const NAMED_ICONS: Readonly<Record<string, NamedIconDef>> = {
  waiting_input: stateIcon("waiting_input"),
  running: stateIcon("running"),
  idle: stateIcon("idle"),
  watching: stateIcon("watching"),
  starting: stateIcon("starting"),
  no_claude: stateIcon("no_claude"),
  exited: stateIcon("exited"),
  unknown: stateIcon("unknown"),
  fresh: { kind: "state", stateClass: "fresh", glyph: FRESH_ICON },
  menu: { kind: "state", stateClass: "menu", glyph: MENU_ICON },
  api_error: { kind: "state", stateClass: "api_error", glyph: API_ERROR_ICON },
  limited: { kind: "badge" },
  agent: { kind: "chip", variant: "agent", glyph: BG_AGENT_GLYPH },
  shell: { kind: "chip", variant: "shell", glyph: SHELL_GLYPH },
  shell_stalled: {
    kind: "chip",
    variant: "shell",
    glyph: SHELL_GLYPH,
    stalled: true,
  },
  monitor: { kind: "chip", variant: "monitor", glyph: MONITOR_GLYPH },
  mcp: { kind: "chip", variant: "mcp", glyph: MCP_TASK_GLYPH },
  vitest: { kind: "chip", variant: "vitest", glyph: VITEST_GLYPH },
};

/** One session-list icon on its own, drawn by the same markup as the list; nothing for an unknown name. */
export function NamedIcon({ name }: { name: string }) {
  const def = Object.hasOwn(NAMED_ICONS, name) ? NAMED_ICONS[name] : undefined;
  switch (def?.kind) {
    case "state":
      return <StateGlyph stateClass={def.stateClass} glyph={def.glyph} />;
    case "badge":
      return <LimitBadge />;
    case "chip":
      return (
        <ActivityChip
          variant={def.variant}
          glyph={def.glyph}
          stalled={def.stalled}
        />
      );
    default:
      return null;
  }
}
