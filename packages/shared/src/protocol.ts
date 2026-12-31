import { z } from "zod";
import { claudeArgsSchema } from "./claude-args.js";
import {
  dashboardSettingsSchema,
  fileSizeLimitsSchema,
  footerThresholdsSchema,
  logFileMaxMbSchema,
  notificationSettingsSchema,
} from "./config.js";
import { launchPresetSchema, launchPresetsSchema } from "./launch-presets.js";
import { notificationSchema, notifyKindSchema } from "./notifications.js";
import { DEFAULT_PHOTO_FOLDER, photoEntrySchema } from "./photo-shelf.js";
import { isUuidSid } from "./save-file.js";

/** Response returned by the server's /healthz endpoint. */
export const healthResponseSchema = z.object({
  status: z.literal("ok"),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;

/**
 * Terminal view ID (expected to be a client-generated UUID).
 * Only alphanumerics and hyphens are allowed, since it is embedded in the server session name `zk-<termId>`.
 */
export const termIdSchema = z
  .string()
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/,
    "termId must be [A-Za-z0-9-] (max 64 chars)",
  );

export type TermId = z.infer<typeof termIdSchema>;

/**
 * Immutable session (window) ID. Two forms exist:
 * - owned: SessionRegistry's immutable ID (UUID)
 * - legacy: canonical window ID `@N` (immutable across rename and renumber)
 *
 * Both forms are accepted (restricting to only one would reject the entire
 * state.sync originating from owned, so new/restored cockpit terminals would never appear
 * in the list. The source of truth is protocol.test.ts).
 */
export const cockpitTerminalIdSchema = z
  .string()
  .regex(
    /^(@\d+|[A-Za-z0-9][A-Za-z0-9-]{0,127})$/,
    "cockpitTerminalId must be a legacy window id (@N) or an owned session id",
  );

export type CockpitTerminalId = z.infer<typeof cockpitTerminalIdSchema>;

/**
 * Session (window) state (detection lives in shared/session-state.ts).
 * "running_bg_agent" means the normal spinner is gone and only the agent-group
 * panel at the bottom remains, i.e. a subagent is running. "starting" is the
 * transient state right after restore/new where claude has not yet appeared in
 * the process tree (it resolves to "no_claude" once the grace period is exceeded).
 * "watching" means the turn has ended but the on-screen task list still shows
 * remaining work — the session is standing by (e.g. watching another session),
 * not completed.
 * "exited" means the terminal's own process has ended: nothing is left to type into, and the pane
 * only shows whatever it rendered last. It is reported from the process, not from the screen.
 * "unknown" appears only when detection was skipped due to pane_in_mode (copy-mode etc.) and there is not yet a previous state to retain.
 */
export const cockpitTerminalStateSchema = z.enum([
  "waiting_input",
  "running",
  "running_bg_agent",
  "idle",
  "watching",
  "no_claude",
  "exited",
  "starting",
  "unknown",
]);

export type CockpitTerminalState = z.infer<typeof cockpitTerminalStateSchema>;

/**
 * One account usage limit: the rounded used percentage and, when known, the epoch-ms reset time.
 * Filled from the statusLine bridge; the footer renders a live reset countdown from `resetsAt`.
 */
export const usageLimitSchema = z.object({
  usedPercent: z.number().int().min(0),
  resetsAt: z.number().int().optional(),
});

export type UsageLimit = z.infer<typeof usageLimitSchema>;

/**
 * Account usage limits Claude Code exposes to its statusLine (5-hour window and weekly). These are
 * global to the Claude account; the server reconciles the per-session readings into one and delivers
 * it via `state.sync`'s `accountLimits`. Each window is absent until the bridge has reported it.
 *
 * `capturedAt` (epoch ms) is when the server last received a statusLine reading, refreshed even when the
 * reconciled value is unchanged. The reading only advances when a hook-registered session takes a turn,
 * so the footer uses this to flag a value that has gone unrefreshed as possibly stale.
 */
export const usageLimitsSchema = z.object({
  fiveHour: usageLimitSchema.optional(),
  week: usageLimitSchema.optional(),
  capturedAt: z.number().int().optional(),
});

export type UsageLimits = z.infer<typeof usageLimitsSchema>;

/** What the session status footer counted from the transcript's start up to its most recent compaction. */
export const usageBeforeCompactionSchema = z.object({
  sessionTokens: z.number().int().min(0),
  subagentTokens: z.number().int().min(0),
  elapsedMs: z.number().int().min(0),
});

/**
 * Session status-footer material. `turn*` counts from the most recent human prompt; `session*` from
 * the most recent compaction (the whole transcript when it was never compacted). `*StartedAt` are epoch ms — the client renders live elapsed as `now - start`.
 * Tokens/timestamps derive from the transcript (no user setup). Account usage limits are global, not
 * per session, so they ride on `state.sync`'s `accountLimits` rather than here.
 */
export const sessionUsageSchema = z.object({
  turnTokens: z.number().int().min(0),
  sessionTokens: z.number().int().min(0),
  /** Tokens the session's subagents spent, apart from `sessionTokens` (a subagent has its own transcript). */
  subagentTokens: z.number().int().min(0).default(0),
  turnStartedAt: z.number().int(),
  sessionStartedAt: z.number().int(),
  /** Absent when the session was never compacted. */
  beforeCompaction: usageBeforeCompactionSchema.optional(),
});

export type SessionUsage = z.infer<typeof sessionUsageSchema>;
export type UsageBeforeCompaction = z.infer<typeof usageBeforeCompactionSchema>;

/** The steps a starting Cockpit Terminal goes through, in order. */
export const startupStepSchema = z.enum(["shell", "claude", "connect"]);

export type StartupStep = z.infer<typeof startupStepSchema>;

/** How many of a session's current batch of subagents are done, and which running ones are quiet. */
export const subagentProgressSchema = z.object({
  done: z.number().int().min(0),
  total: z.number().int().min(0),
  /** Longest quiet first; `quietSince` is the epoch ms of its last write. */
  quiet: z
    .array(
      z.object({
        label: z.string().optional(),
        quietSince: z.number().int(),
      }),
    )
    .default([]),
});

export type SubagentProgress = z.infer<typeof subagentProgressSchema>;

/**
 * A tool call waiting on the user: an approval to run it (with the command, file, URL or pattern it
 * would act on, when the tool has one), or an answer to the question it asks.
 */
export const pendingPromptSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("approval"),
    tool: z.string(),
    target: z.string().optional(),
  }),
  z.object({ kind: z.literal("question"), text: z.string() }),
]);

export type PendingPrompt = z.infer<typeof pendingPromptSchema>;

/** Per-window snapshot distributed via state.sync. */
export const cockpitTerminalInfoSchema = z.object({
  cockpitTerminalId: cockpitTerminalIdSchema,
  name: z.string(),
  org: z.string(),
  repo: z.string(),
  /** The pane's working directory; the scanned repo containing it is the terminal's repo. Absent for old servers. */
  cwd: z.string().optional(),
  state: cockpitTerminalStateSchema,
  /** First 30 characters of the first user utterance in the jsonl (null when there is no utterance or it cannot be read). */
  title: z.string().nullable(),
  /**
   * The running claude's session-id (sid; the key for the custom title, and also
   * used to build the client's resume command). Absent for windows where claude
   * is not started, when sid detection fails, or with old servers. optional for old-server compatibility.
   */
  sid: z.string().max(256).optional(),
  active: z.boolean(),
  /**
   * Total number of running subagents (including nested grandchildren and beyond).
   * An approximation counted by the mtime freshness of subagents/*.jsonl, floored to 1 whenever the
   * bg-agent tray is present. An orthogonal attribute populated independent of the lifecycle state
   * (so it survives the running state, not only running_bg_agent). 0/absent means no background
   * subagent. Optional for old-server compatibility.
   */
  runningSubagents: z.number().int().min(0).optional(),
  /**
   * Number of persistent background shells (Bash run_in_background).
   * The count of tasks/<ID>.output files (held by the live wrapper's fd1) whose <ID>
   * matches a backgroundTaskId in the transcript. Orthogonal to the main state
   * (meaningful in any state). optional for old-server compatibility (not fetched, i.e. feature off, means absent).
   */
  shellsRunning: z.number().int().min(0).optional(),
  /**
   * Number of running command-based Monitors (Claude Code's background watchers). Orthogonal to the
   * main state (meaningful in any state). optional for old-server compatibility (absent means zero or unfetched).
   */
  monitorsRunning: z.number().int().min(0).optional(),
  /**
   * Number of MCP tool calls Claude Code moved to the background, read from its footer. Orthogonal to
   * the main state. optional for old-server compatibility (absent means zero or unfetched).
   */
  mcpTasksRunning: z.number().int().min(0).optional(),
  /**
   * Number of running vitest processes in this session's process subtree — the sustained signal for
   * which worktree's tests are eating the CPU. Orthogonal to the main state (meaningful in any state).
   * optional for old-server compatibility (absent means zero or unfetched).
   */
  vitestRunning: z.number().int().min(0).optional(),
  /**
   * Whether Claude Code's usage limit has been reached. Detected via the limit
   * banner text at the bottom of the screen (isLimitReached in shared/session-state.ts).
   * Orthogonal to the main state (meaningful in any state). optional for old-server compatibility (not sent is treated as false).
   */
  limited: z.boolean().optional(),
  /**
   * Whether one of Claude Code's built-in menu/overlay screens (/usage, /status, /login, /model,
   * /mcp, …) is open. Detected from the captured screen (isMenuOpen in shared/session-state.ts).
   * Orthogonal to the main state: it only overrides the rendered state glyph (settings icon).
   * optional for old-server compatibility (not sent is treated as false).
   */
  menuOpen: z.boolean().optional(),
  /**
   * Whether the latest turn ended on an API error (`API Error: …` near the bottom of the captured
   * screen; hasApiError in shared/session-state.ts). Orthogonal to the main state: it only overrides an
   * idle state glyph. optional for old-server compatibility (not sent is treated as false).
   */
  apiError: z.boolean().optional(),
  /**
   * Model id answering in this terminal (e.g. `claude-opus-5`), for the status footer. The server reads
   * it from Claude Code's statusLine, falling back to the newest assistant reply in the transcript.
   * Absent for old servers, and while neither source knows it. Kept out of `usage`, which a terminal
   * with no readable transcript does not have at all.
   */
  model: z.string().max(256).optional(),
  /**
   * Token totals and elapsed anchors for the session status footer. Absent for old servers or when
   * the transcript can't be read.
   */
  usage: sessionUsageSchema.optional(),
  /**
   * How far a starting terminal has come: the shell is up (`shell`), claude is running (`claude`),
   * claude has reported its session (`connect`). Absent once it is ready, when its start failed, and
   * for old servers.
   */
  startupStep: startupStepSchema.optional(),
  /**
   * The current batch of subagents (those started this turn plus any still running from before it),
   * while any of them is still running. Absent otherwise, and for old servers.
   */
  subagentProgress: subagentProgressSchema.optional(),
  /**
   * What a terminal waiting for input is waiting on: the tool call its PermissionRequest hook asked to
   * approve, or else the question left unanswered in its transcript. Absent otherwise, and for old servers.
   */
  pendingPrompt: pendingPromptSchema.optional(),
});

export type CockpitTerminalInfo = z.infer<typeof cockpitTerminalInfoSchema>;

/**
 * The running claude's session id (sid), for copying to the clipboard verbatim.
 * Returns null for cockpit terminals without a sid (claude not started or undetectable); the caller disables the menu.
 */
export function claudeSessionId(session: {
  sid?: string | undefined;
}): string | null {
  const sid = session.sid;
  if (sid === undefined || sid === "") return null;
  return sid;
}

/** False once the terminal's process has ended or fallen through to a bare shell. */
export function isClaudeRunning(state: CockpitTerminalState): boolean {
  return state !== "exited" && state !== "no_claude";
}

/**
 * Whether a terminal can be relaunched in place. It offers a way back whenever claude is not running
 * there — the process ended, or it fell through to a bare shell — provided the id is one claude can
 * resume a conversation from. A restored terminal with no Claude session id carries a synthetic id
 * instead, which the server declines to restart.
 */
export function canRestartCockpitTerminal(session: {
  cockpitTerminalId: string;
  state: CockpitTerminalState;
}): boolean {
  return (
    !isClaudeRunning(session.state) && isUuidSid(session.cockpitTerminalId)
  );
}

const colsSchema = z.number().int().min(1).max(10000);
const rowsSchema = z.number().int().min(1).max(10000);

/** An id in a log line, never free text. Mirrors `LogId` in the server's log_report.rs. */
const logIdSchema = z.string().regex(/^[A-Za-z0-9_.:@%-]{1,64}$/);

// ---- client → server ----

export const termOpenSchema = z.object({
  t: z.literal("term.open"),
  termId: termIdSchema,
  cockpitTerminalId: cockpitTerminalIdSchema.optional(),
  cols: colsSchema,
  rows: rowsSchema,
  opId: logIdSchema.optional(),
});

export const termResizeSchema = z.object({
  t: z.literal("term.resize"),
  termId: termIdSchema,
  cols: colsSchema,
  rows: rowsSchema,
});

export const termSelectSchema = z.object({
  t: z.literal("term.select"),
  termId: termIdSchema,
  cockpitTerminalId: cockpitTerminalIdSchema,
  opId: logIdSchema.optional(),
});

export const termCloseSchema = z.object({
  t: z.literal("term.close"),
  termId: termIdSchema,
});

/**
 * client→server flow-control ACK (watermark scheme).
 * bytes is the amount xterm.js has finished writing (in UTF-16 code units; see shared/flow.ts).
 * An initial send with bytes=0 signals "this client sends ACKs"; on receiving it,
 * the server enables ACK-based pause for that term (clients that do not send it
 * continue to be controlled solely by ws.bufferedAmount as before).
 */
export const termAckSchema = z.object({
  t: z.literal("term.ack"),
  termId: termIdSchema,
  bytes: z.number().int().min(0).max(1_000_000_000),
});

export const cockpitTerminalNewSchema = z.object({
  t: z.literal("cockpitTerminal.new"),
  org: z.string().min(1),
  /** Source Claude session id to fork into the new terminal (duplicate). Omitted for a plain new session. */
  resumeSid: z.string().max(256).optional(),
  /** Extra arguments for this one `claude` launch ("New session with options"). Not remembered. */
  claudeArgs: claudeArgsSchema.optional(),
  /** The term of the view asking, whose size the terminal starts at. */
  termId: termIdSchema.optional(),
  /** The size the asking window last measured, for a window with no term open. Omitted with no termId: the size a view reported last. */
  cols: colsSchema.optional(),
  rows: rowsSchema.optional(),
});

export const cockpitTerminalCloseSchema = z.object({
  t: z.literal("cockpitTerminal.close"),
  cockpitTerminalId: cockpitTerminalIdSchema,
});

/** Tear the terminal down and bring it back under the same id, so its conversation resumes. */
export const cockpitTerminalRestartSchema = z.object({
  t: z.literal("cockpitTerminal.restart"),
  cockpitTerminalId: cockpitTerminalIdSchema,
  /** The term of the view asking, whose size the terminal restarts at. */
  termId: termIdSchema.optional(),
  /** The size the asking window last measured, for a window with no term open. Omitted with no termId: the size a view reported last. */
  cols: colsSchema.optional(),
  rows: rowsSchema.optional(),
});

/**
 * Restart the terminal with extra arguments for this one `claude` launch. Unlike `cockpitTerminal.restart`
 * it ends a running claude first; the conversation resumes under the same id.
 */
export const cockpitTerminalRestartWithOptionsSchema = z.object({
  t: z.literal("cockpitTerminal.restartWithOptions"),
  cockpitTerminalId: cockpitTerminalIdSchema,
  claudeArgs: claudeArgsSchema,
  /** The term of the view asking, whose size the terminal restarts at. */
  termId: termIdSchema.optional(),
  /** The size the asking window last measured, for a window with no term open. Omitted with no termId: the size a view reported last. */
  cols: colsSchema.optional(),
  rows: rowsSchema.optional(),
});

/** New SESSION LIST display order after a row drag (the full ordered list of cockpit terminal ids). */
export const cockpitTerminalReorderSchema = z.object({
  t: z.literal("cockpitTerminal.reorder"),
  order: z.array(cockpitTerminalIdSchema),
});

/** Manual refresh. The server re-evaluates immediately and returns state.sync to the requester. */
export const stateRefreshSchema = z.object({
  t: z.literal("state.refresh"),
});

/**
 * Manual dismissal of a notification (the ✕ in the NOTIFICATION panel). The server
 * removes only dismissible notifications and re-sends notifications.sync to all control clients.
 */
export const notificationDismissSchema = z.object({
  t: z.literal("notification.dismiss"),
  id: z.string().min(1),
});

/**
 * Config change from SETTINGS (currently the display language only). The server
 * persists it to config.json and, via watch, distributes config.sync to all connections.
 */
export const configUpdateSchema = z.object({
  t: z.literal("config.update"),
  language: z.enum(["ja", "en"]),
});

/**
 * Opt-in toggle for the account-usage bridge (SETTINGS / the footer modal). The server persists it to
 * config.json and distributes config.sync; the launch-time statusLine injection reads it per launch.
 */
export const configSetAccountUsageSchema = z.object({
  t: z.literal("config.setAccountUsage"),
  enabled: z.boolean(),
});

/**
 * Toggle for the pinned Memo tab (SETTINGS). The server persists it to config.json and distributes
 * config.sync; the client shows or hides the Memo tab accordingly.
 */
export const configSetMemoEnabledSchema = z.object({
  t: z.literal("config.setMemoEnabled"),
  enabled: z.boolean(),
});

/**
 * External editor command change from SETTINGS. The server persists it to config.json and
 * distributes config.sync, like the language change. A blank value clears it.
 */
export const configSetEditorSchema = z.object({
  t: z.literal("config.setEditor"),
  editor: z.string(),
});

/**
 * Photo shelf folder change from SETTINGS. The server persists it to config.json and distributes
 * config.sync. A blank value goes back to the default folder.
 */
export const configSetPhotoFolderSchema = z.object({
  t: z.literal("config.setPhotoFolder"),
  photoFolder: z.string(),
});

/**
 * The saved launch-option presets from SETTINGS or the launch-options form. The whole list is sent;
 * the server persists it to config.json and distributes config.sync.
 */
export const configSetLaunchPresetsSchema = z.object({
  t: z.literal("config.setLaunchPresets"),
  launchPresets: z.array(launchPresetSchema),
});

/**
 * Status-footer severity threshold change from SETTINGS. The server persists it to config.json and
 * distributes config.sync, like the language change.
 */
export const configSetFooterThresholdsSchema = z.object({
  t: z.literal("config.setFooterThresholds"),
  footerThresholds: footerThresholdsSchema,
});

/**
 * Per-category notification switches change from SETTINGS. The whole settings object is sent (small,
 * and the UI edits it as a unit); the server persists it to config.json and distributes config.sync.
 */
export const configSetNotificationsSchema = z.object({
  t: z.literal("config.setNotifications"),
  notifications: notificationSettingsSchema,
});

/**
 * Dashboard page change from SETTINGS. The whole settings object is sent (the three fields are
 * edited as a unit); the server persists it to config.json and distributes config.sync.
 */
export const configSetDashboardSchema = z.object({
  t: z.literal("config.setDashboard"),
  dashboard: dashboardSettingsSchema,
});

/**
 * Viewer file-size limits change from SETTINGS. Both sizes are sent together; the server persists them
 * to config.json and distributes config.sync.
 */
export const configSetFileSizeLimitsSchema = z.object({
  t: z.literal("config.setFileSizeLimits"),
  fileSizeLimits: fileSizeLimitsSchema,
});

/** How large one log file may get, from SETTINGS. The server persists it and distributes config.sync. */
export const configSetLogFileMaxMbSchema = z.object({
  t: z.literal("config.setLogFileMaxMb"),
  logFileMaxMb: logFileMaxMbSchema,
});

/** Whether server.log takes new lines, from SETTINGS. The server persists it and distributes config.sync. */
export const configSetServerLogEnabledSchema = z.object({
  t: z.literal("config.setServerLogEnabled"),
  enabled: z.boolean(),
});

/** Whether operations.log takes new lines, from SETTINGS. The server persists it and distributes config.sync. */
export const configSetOperationsLogEnabledSchema = z.object({
  t: z.literal("config.setOperationsLogEnabled"),
  enabled: z.boolean(),
});

const logCount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** One opening of a terminal, from the switch until it can be shown. Times are in milliseconds. */
const terminalOpenEntrySchema = z.strictObject({
  kind: z.literal("operation"),
  op: z.literal("terminal.open"),
  opId: logIdSchema,
  cockpitTerminalId: logIdSchema,
  totalMs: logCount,
  /** `left`: switched away from before it could be shown. */
  outcome: z.enum(["shown", "left", "disconnected"]),
  /** `keep_live`: attached in the background, to be kept ready. */
  cause: z.enum([
    "first",
    "switch",
    "reconnect",
    "history_replaced",
    "keep_live",
  ]),
  /** It already held the history, so nothing was replayed. */
  keptLive: z.boolean(),
  replayChars: logCount,
  /** Always 0; kept so older logs parse. */
  sizeChanges: logCount,
  pullBacks: logCount,
  rows: logCount,
  firstByteMs: logCount.optional(),
  parseMs: logCount,
  /** Always 0; kept so older logs parse. */
  resizeMs: logCount,
  /** How long the main thread was too busy to answer a timer. */
  blockedMs: logCount,
  settleMs: logCount.optional(),
  drawMs: logCount.optional(),
});

/**
 * A new Cockpit Terminal, from pressing `+` (or duplicating) until its startup card goes away. Each
 * `…Ms` is when the step was first seen; the steps arrive with state.sync, as the viewer sees them.
 */
const terminalStartEntrySchema = z.strictObject({
  kind: z.literal("operation"),
  op: z.literal("terminal.start"),
  opId: logIdSchema,
  /** Absent when it never reached the list. */
  cockpitTerminalId: logIdSchema.optional(),
  totalMs: logCount,
  /** `failed`: claude did not start. `closed`: closed before it was ready. */
  outcome: z.enum(["ready", "failed", "closed", "timeout"]),
  cause: z.enum(["new", "duplicate"]),
  listedMs: logCount.optional(),
  shellMs: logCount.optional(),
  claudeMs: logCount.optional(),
  connectMs: logCount.optional(),
  readyMs: logCount.optional(),
  blockedMs: logCount,
});

/**
 * A run of typing into one terminal, ended by a pause. `arrive…` is from sending a key until the next
 * output arrived, `echo…` until xterm had parsed it. Keys typed while output was streaming are not
 * measured, as that output is not their echo.
 */
const terminalInputEntrySchema = z.strictObject({
  kind: z.literal("operation"),
  op: z.literal("terminal.input"),
  opId: logIdSchema,
  cockpitTerminalId: logIdSchema,
  totalMs: logCount,
  outcome: z.literal("ended"),
  keys: logCount,
  measured: logCount,
  arriveP50Ms: logCount.optional(),
  arriveP90Ms: logCount.optional(),
  arriveMaxMs: logCount.optional(),
  echoP50Ms: logCount.optional(),
  echoP90Ms: logCount.optional(),
  echoMaxMs: logCount.optional(),
  blockedMs: logCount,
});

const operationEntrySchema = z.discriminatedUnion("op", [
  terminalOpenEntrySchema,
  terminalStartEntrySchema,
  terminalInputEntrySchema,
]);

/**
 * What the client may have logged. Strict, as `operations.log` takes nothing but ids, numbers and
 * fixed words; the server checks it again (log_report.rs).
 */
export const logEntrySchema = z.discriminatedUnion("kind", [
  operationEntrySchema,
  z.strictObject({
    kind: z.literal("error"),
    message: z.string().max(500),
  }),
  z.strictObject({
    kind: z.literal("blank_terminal"),
    cockpitTerminalId: logIdSchema,
    cols: logCount,
    rows: logCount,
    writtenChars: logCount,
    replaying: z.boolean(),
  }),
  /** A terminal was attached or switched to, and its history did not start arriving. */
  z.strictObject({
    kind: z.literal("output_not_received"),
    cockpitTerminalId: logIdSchema,
    after: z.enum(["attach", "switch"]),
    waitedMs: logCount,
  }),
  /** Output arrived, and writing it to the terminal made no progress. */
  z.strictObject({
    kind: z.literal("output_not_written"),
    cockpitTerminalId: logIdSchema,
    waitedMs: logCount,
    unwrittenChars: logCount,
    /** Steps the client has not yet handed to xterm. */
    queuedSteps: logCount,
    /** Writes handed to xterm whose callback has not come back. */
    xtermWrites: logCount,
    /** Writes xterm holds and has not parsed; absent when xterm does not tell. */
    xtermUnparsed: logCount.optional(),
    replaying: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("input"),
    at: z.string(),
    event: z.string(),
    key: z.string().optional(),
    keyCode: logCount.optional(),
    isComposing: z.boolean().optional(),
    inputType: z.string().optional(),
    data: z.string().nullable().optional(),
    dataLength: logCount.optional(),
    valueLength: logCount,
    valueTail: z.string(),
    selectionStart: logCount.nullable(),
    selectionEnd: logCount.nullable(),
    target: z.string().optional(),
    relatedTarget: z.string().optional(),
  }),
]);

export const logRecordSchema = z.strictObject({
  /** How long before the report it happened. */
  agoMs: logCount,
  entry: logEntrySchema,
});

export const MAX_LOG_RECORDS_PER_REPORT = 500;

/** Records for the server to write to its log files. */
export const logReportSchema = z.object({
  t: z.literal("log.report"),
  records: z.array(logRecordSchema).max(MAX_LOG_RECORDS_PER_REPORT),
  /** How many records were let go of since the last report, as too many waited to be sent. */
  dropped: logCount,
});

/**
 * Install zashiki's Claude Code hooks + statusLine into ~/.claude/settings.json (first-run wizard
 * or SETTINGS). Idempotent; the server broadcasts the resulting `hooks.status`.
 */
export const hooksRegisterSchema = z.object({
  t: z.literal("hooks.register"),
});

/**
 * Remove only zashiki's entries from ~/.claude/settings.json (restoring any wrapped legacy
 * statusLine). The server broadcasts the resulting `hooks.status`.
 */
export const hooksUnregisterSchema = z.object({
  t: z.literal("hooks.unregister"),
});

/**
 * On-demand "Check for updates" from SETTINGS. The server checks GitHub Releases immediately
 * and replies with `update.check.result`; a newer version also arrives as a notification.
 */
export const updateCheckSchema = z.object({
  t: z.literal("update.check"),
});

/**
 * Trigger a self-update from the header Update button. On a Homebrew-cask desktop install the server
 * pre-downloads the cask, then a detached helper upgrades and relaunches; otherwise it opens the
 * releases page. Progress arrives via `update.status`.
 */
export const updatePerformSchema = z.object({
  t: z.literal("update.perform"),
});

/**
 * Re-read the signed-in Claude account and reply with `account.status`. Claude Code auth is global per
 * OS user, so a switch reaches new sessions automatically but not already-running ones. When
 * `restartSessions` is true the server first restarts every Cockpit Terminal with `--resume` so their
 * `claude` re-reads the switched account (the client sets it only after confirming, and only when
 * running Cockpit Terminals exist).
 */
export const accountRefreshSchema = z.object({
  t: z.literal("account.refresh"),
  restartSessions: z.boolean(),
});

/**
 * Start the interactive `claude auth login` (browser OAuth) to sign in or switch accounts; the server
 * broadcasts a fresh `account.status` once login finishes.
 */
export const accountLoginSchema = z.object({
  t: z.literal("account.login"),
});

/** Sign out via `claude auth logout`; the server broadcasts a fresh `account.status` afterwards. */
export const accountLogoutSchema = z.object({
  t: z.literal("account.logout"),
});

/**
 * Re-scan the machine for Claude Code CLI installations; the server broadcasts a fresh `runtime.info`
 * (the SETTINGS "Claude Code" tab refresh).
 */
export const runtimeQuerySchema = z.object({
  t: z.literal("runtime.query"),
});

/**
 * Update the active Claude Code CLI. Offered only when the active install is the native installer
 * (`claude update`); progress arrives via `runtime.update.status` and a fresh `runtime.info` follows.
 */
export const runtimeUpdateSchema = z.object({
  t: z.literal("runtime.update"),
});

export const clientMessageSchema = z.discriminatedUnion("t", [
  termOpenSchema,
  termResizeSchema,
  termSelectSchema,
  termCloseSchema,
  termAckSchema,
  cockpitTerminalNewSchema,
  cockpitTerminalCloseSchema,
  cockpitTerminalRestartSchema,
  cockpitTerminalRestartWithOptionsSchema,
  cockpitTerminalReorderSchema,
  stateRefreshSchema,
  notificationDismissSchema,
  configUpdateSchema,
  configSetAccountUsageSchema,
  configSetMemoEnabledSchema,
  configSetEditorSchema,
  configSetPhotoFolderSchema,
  configSetLaunchPresetsSchema,
  configSetFooterThresholdsSchema,
  configSetNotificationsSchema,
  configSetDashboardSchema,
  configSetFileSizeLimitsSchema,
  configSetLogFileMaxMbSchema,
  configSetServerLogEnabledSchema,
  configSetOperationsLogEnabledSchema,
  logReportSchema,
  hooksRegisterSchema,
  hooksUnregisterSchema,
  updateCheckSchema,
  updatePerformSchema,
  accountRefreshSchema,
  accountLoginSchema,
  accountLogoutSchema,
  runtimeQuerySchema,
  runtimeUpdateSchema,
]);

export type ClientMessage = z.infer<typeof clientMessageSchema>;
export type AccountRefreshMessage = z.infer<typeof accountRefreshSchema>;
export type NotificationDismissMessage = z.infer<
  typeof notificationDismissSchema
>;
export type ConfigUpdateMessage = z.infer<typeof configUpdateSchema>;
export type LogEntry = z.infer<typeof logEntrySchema>;
export type LogRecord = z.infer<typeof logRecordSchema>;
export type TerminalOpenEntry = z.infer<typeof terminalOpenEntrySchema>;
export type TerminalStartEntry = z.infer<typeof terminalStartEntrySchema>;
export type TerminalInputEntry = z.infer<typeof terminalInputEntrySchema>;
export type TermOpenMessage = z.infer<typeof termOpenSchema>;
export type TermAckMessage = z.infer<typeof termAckSchema>;

// ---- server → client ----

export const stateSyncSchema = z.object({
  t: z.literal("state.sync"),
  cockpitTerminals: z.array(cockpitTerminalInfoSchema),
  /** All orgs from repos.conf plus detected orgs (in display order). Orgs with zero cockpit terminals are not removed. */
  orgs: z.array(z.string()),
  /**
   * org name → display color (as noted in repos.conf). Unspecified orgs are absent (drawn with the default color).
   * Defaults to an empty map when omitted, for old-server compatibility (so state.sync is not dropped during rolling updates).
   */
  orgColors: z.record(z.string(), z.string()).default({}),
  /**
   * org name → display alias (as noted in repos.conf). Unspecified orgs are absent (shown by identity).
   * Defaults to an empty map when omitted, for old-server compatibility (so state.sync is not dropped during rolling updates).
   */
  orgAliases: z.record(z.string(), z.string()).default({}),
  /**
   * Account-wide Claude Code usage, reconciled by the server from every session's statusLine reading
   * into one account-global value. Absent until the bridge has reported any (and on old servers).
   */
  accountLimits: usageLimitsSchema.optional(),
});

export const termReconnectSchema = z.object({
  t: z.literal("term.reconnect"),
  termIds: z.array(termIdSchema),
});

export { notifyKindSchema };

export type NotifyKind = z.infer<typeof notifyKindSchema>;

export const notifySchema = z.object({
  t: z.literal("notify"),
  kind: notifyKindSchema,
  cockpitTerminalId: cockpitTerminalIdSchema,
  title: z.string(),
});

/**
 * Selects (brings to the front) a window without showing a notification. Unlike
 * `notify`, this drives selection directly — it is broadcast when an external caller
 * (e.g. a clicked desktop notification, via POST /api/focus) asks to focus a session.
 */
export const selectSchema = z.object({
  t: z.literal("select"),
  cockpitTerminalId: cockpitTerminalIdSchema,
});

export const errorMessageSchema = z.object({
  t: z.literal("error"),
  code: z.string(),
  message: z.string(),
});

/**
 * Distribution of live-applied config. The server watches config.json and pushes
 * to all control clients on change. It also sends the current value once right after
 * connecting. The wire format is flat (the same shape as the config file / ZashikiConfig in shared/config).
 */
export const configSyncSchema = z.object({
  t: z.literal("config.sync"),
  notifySound: z.boolean(),
  /** Whether the server polls GitHub Releases for updates (defaults on; omitted by old servers). */
  updateCheck: z.boolean().catch(true).default(true),
  /** Persisted display language (null when unset, i.e. deferred to the client's browser detection). */
  language: z.enum(["ja", "en"]).nullable().default(null),
  /** Whether the account-usage bridge is opted in (defaults off; omitted by old servers). */
  accountUsage: z.boolean().catch(false).default(false),
  /** Whether the pinned Memo tab is enabled (defaults off; omitted by old servers). */
  memoEnabled: z.boolean().catch(false).default(false),
  /** External editor command for opening files (null when unset; omitted by old servers). */
  editor: z.string().nullable().catch(null).default(null),
  /** Status-footer severity thresholds (defaults to the current bands; omitted by old servers). */
  footerThresholds: footerThresholdsSchema,
  /** Per-category notification switches (defaults to the standard set; omitted by old servers). */
  notifications: notificationSettingsSchema,
  /** The dashboard page shown at launch / on wake (defaults to off; omitted by old servers). */
  dashboard: dashboardSettingsSchema,
  /** How large a file the Viewer opens (defaults to 20 MiB / 200 MiB; omitted by old servers). */
  fileSizeLimits: fileSizeLimitsSchema,
  /** How large one log file may get, in MB (defaults to 10; omitted by old servers). */
  logFileMaxMb: logFileMaxMbSchema,
  /** Whether server.log takes new lines (defaults on; omitted by old servers). */
  serverLogEnabled: z.boolean().catch(true).default(true),
  /** Whether operations.log takes new lines (defaults on; omitted by old servers). */
  operationsLogEnabled: z.boolean().catch(true).default(true),
  /** The folder the photo shelf watches, as configured (defaults to ~/Downloads; omitted by old servers). */
  photoFolder: z
    .string()
    .catch(DEFAULT_PHOTO_FOLDER)
    .default(DEFAULT_PHOTO_FOLDER),
  /** The saved launch-option presets, shared by every org (defaults to none; omitted by old servers). */
  launchPresets: launchPresetsSchema,
});

/**
 * Full distribution of in-app notifications. The server pushes the notification
 * list it holds in memory to all control clients on change. It also sends the
 * current value once right after connecting (same manner as config.sync). It sends
 * the full set rather than a diff, and the client replaces the whole list (the count
 * is small, so it does not warrant the complexity of add/remove diffing).
 */
export const notificationsSyncSchema = z.object({
  t: z.literal("notifications.sync"),
  items: z.array(notificationSchema),
});

/**
 * Distribution of the single app-wide memo (Markdown text). Sent once right after connecting (same
 * manner as config.sync) and re-sent whenever the memo is written or externally edited.
 */
export const memoSyncSchema = z.object({
  t: z.literal("memo.sync"),
  text: z.string().default(""),
});

/**
 * The newest images in the photo shelf's folder, newest first. Sent right after connecting and
 * whenever the folder or its listing changes. `folder` is as configured.
 */
export const photosSyncSchema = z.object({
  t: z.literal("photos.sync"),
  folder: z.string().default(DEFAULT_PHOTO_FOLDER),
  photos: z.array(photoEntrySchema).default([]),
});

/**
 * Whether zashiki's Claude Code integration is present in ~/.claude/settings.json. Sent right after
 * connecting and after each register/unregister. Drives the first-run wizard and the SETTINGS toggle.
 * `statusLineConflict` means a non-zashiki statusLine occupies the slot (registering wraps it to
 * preserve it). Booleans default off for old-server compatibility.
 */
export const hooksStatusSchema = z.object({
  t: z.literal("hooks.status"),
  hooksRegistered: z.boolean().catch(false).default(false),
  statusLineRegistered: z.boolean().catch(false).default(false),
  statusLineConflict: z.boolean().catch(false).default(false),
});

/**
 * Reply to `update.check`, sent only to the requester so SETTINGS can show feedback.
 * `version` is the newer version when `status` is `"available"`, and null otherwise.
 */
export const updateCheckResultSchema = z.object({
  t: z.literal("update.check.result"),
  status: z.enum(["available", "upToDate", "error"]),
  version: z.string().nullable(),
});

/**
 * Progress of an `update.perform`, broadcast to all connections. `running` while the download runs,
 * `relaunching` once the download is verified and the detached updater has started (the app is about
 * to quit, upgrade, and reopen), `opened` when the env is not a cask install so the releases page was
 * opened instead, `failed` when the download or launching the updater fails (`detail` carries the brew
 * stderr tail; null otherwise). A failure during the detached upgrade is surfaced by the updater
 * itself (a notification plus `~/Library/Logs/zashiki/update.log`), not here.
 */
export const updateStatusSchema = z.object({
  t: z.literal("update.status"),
  state: z.enum(["running", "relaunching", "opened", "failed"]),
  detail: z.string().nullable(),
});

/**
 * The signed-in Claude account (from `claude auth status`). Sent right after connecting and again in
 * reply to each `account.refresh`. `email` is null when not signed in or when the status could not be
 * read. Auth is global per OS user, so this reflects every session at once.
 */
export const accountStatusSchema = z.object({
  t: z.literal("account.status"),
  loggedIn: z.boolean().catch(false).default(false),
  email: z.string().nullable().catch(null).default(null),
});

/** How a detected `claude` CLI is managed on disk (the client maps each to a display label). */
export const installMethodSchema = z.enum([
  "native",
  "npm_global",
  "volta",
  "homebrew",
  "unknown",
]);

/** One detected Claude Code CLI installation (an element of `runtime.info`). */
export const claudeInstallSchema = z.object({
  method: installMethodSchema,
  /** Absolute, symlink-resolved path to the binary. */
  path: z.string(),
  /** Version reported by `<path> --version`; null when it could not be read. */
  version: z.string().nullable(),
  /** True for the single install resolved first on `$PATH` — the one that launches sessions. */
  isActive: z.boolean(),
});

/**
 * The Claude Code CLI installations detected on this machine (active + leftovers). Sent right after
 * connecting and in reply to each `runtime.query` / after a `runtime.update`. Exactly one is `isActive`
 * when any resolve on `$PATH`.
 */
export const runtimeInfoSchema = z.object({
  t: z.literal("runtime.info"),
  installs: z.array(claudeInstallSchema).default([]),
});

/**
 * Progress of a `runtime.update`, broadcast to all connections. `unsupported` means the active install
 * is not the native installer, so in-app update is not offered for it. `detail` carries the command
 * output tail on `failed`; null otherwise.
 */
export const runtimeUpdateStatusSchema = z.object({
  t: z.literal("runtime.update.status"),
  state: z.enum(["running", "done", "failed", "unsupported"]),
  detail: z.string().nullable(),
});

export const serverMessageSchema = z.discriminatedUnion("t", [
  stateSyncSchema,
  termReconnectSchema,
  notifySchema,
  selectSchema,
  errorMessageSchema,
  configSyncSchema,
  notificationsSyncSchema,
  memoSyncSchema,
  photosSyncSchema,
  hooksStatusSchema,
  updateCheckResultSchema,
  updateStatusSchema,
  accountStatusSchema,
  runtimeInfoSchema,
  runtimeUpdateStatusSchema,
]);

export type ServerMessage = z.infer<typeof serverMessageSchema>;
export type AccountStatusMessage = z.infer<typeof accountStatusSchema>;
export type HooksStatusMessage = z.infer<typeof hooksStatusSchema>;
export type SelectMessage = z.infer<typeof selectSchema>;
export type ErrorMessage = z.infer<typeof errorMessageSchema>;
export type StateSyncMessage = z.infer<typeof stateSyncSchema>;
export type NotifyMessage = z.infer<typeof notifySchema>;
export type ConfigSyncMessage = z.infer<typeof configSyncSchema>;
export type NotificationsSyncMessage = z.infer<typeof notificationsSyncSchema>;
export type MemoSyncMessage = z.infer<typeof memoSyncSchema>;
export type PhotosSyncMessage = z.infer<typeof photosSyncSchema>;
export type UpdateCheckResultMessage = z.infer<typeof updateCheckResultSchema>;
export type UpdateStatusMessage = z.infer<typeof updateStatusSchema>;
export type UpdateStatusState = UpdateStatusMessage["state"];
export type ClaudeInstall = z.infer<typeof claudeInstallSchema>;
export type InstallMethod = z.infer<typeof installMethodSchema>;
export type RuntimeInfoMessage = z.infer<typeof runtimeInfoSchema>;
export type RuntimeUpdateStatusMessage = z.infer<
  typeof runtimeUpdateStatusSchema
>;
export type RuntimeUpdateState = RuntimeUpdateStatusMessage["state"];

// ---- Claude Code hooks → server（POST /api/hooks/event）----

/**
 * Hook event kind (hooks/notify-event.sh maps it from Claude Code's hook name).
 * session_start=SessionStart / prompt=UserPromptSubmit / tool=PostToolUse /
 * waiting=Notification / permission=PermissionRequest / done=Stop / subagent_end=SubagentStop.
 */
export const hookEventKindSchema = z.enum([
  "session_start",
  "prompt",
  "tool",
  "waiting",
  "permission",
  "done",
  "subagent_end",
]);

export type HookEventKind = z.infer<typeof hookEventKindSchema>;

export const hookEventRequestSchema = z.object({
  kind: hookEventKindSchema,
  /** Claude Code's session_id (sid; the primary key for window resolution). */
  sid: z.string().max(256).optional(),
  /** The cwd at the time the hook fired (fallback key when resolution by sid fails). */
  cwd: z.string().max(4096).optional(),
  /**
   * The agent a subagent_end came from; absent on every other kind. Snake-cased like `sid` and
   * `cwd`: this body is written by hooks/notify-event.sh, not by the camelCase WS protocol.
   */
  agent_id: z.string().max(256).optional(),
  /** The Cockpit Terminal the hook's claude runs in (`ZK_COCKPIT_TERMINAL_ID`, set by zashiki at launch). */
  cockpit_terminal_id: z.string().max(256).optional(),
  /** The parent of the hook command's process, from which the server finds the claude that fired it. */
  hook_parent_pid: z.number().int().nullable().optional(),
  /** The tool a permission asks to run, or a tool event ran; absent on every other kind. */
  tool_name: z.string().max(256).optional(),
  /** The few fields of that call's input the session info pane shows, cut short by the script. */
  tool_input: z.record(z.string(), z.string()).nullable().optional(),
  /** What a waiting event puts on screen (`permission_prompt`, `elicitation_dialog`). */
  notification_type: z.string().max(64).optional(),
});

export type HookEventRequest = z.infer<typeof hookEventRequestSchema>;

export const hookEventResponseSchema = z.object({
  ok: z.literal(true),
  /** Whether the event could be mapped to a work window (notifications are emitted only in this case). */
  matched: z.boolean(),
});

export type HookEventResponse = z.infer<typeof hookEventResponseSchema>;

// ---- notification click → server（POST /api/focus）----

/**
 * Request a session be brought to the front, resolving the window the same way hook
 * events do (sid first, cwd as fallback). Sent when a native desktop notification is
 * clicked, so the originating session can be selected in an already-open app.
 */
export const focusRequestSchema = z.object({
  /** Claude Code's session_id (sid; the primary key for window resolution). */
  sid: z.string().max(256).optional(),
  /** The cwd of the session (fallback key when resolution by sid fails). */
  cwd: z.string().max(4096).optional(),
});

export type FocusRequest = z.infer<typeof focusRequestSchema>;

export const focusResponseSchema = z.object({
  /** Whether the request mapped to a live window (a `select` was broadcast only then). */
  resolved: z.boolean(),
  /** The resolved window id (absent when unresolved); lets the caller decide how to raise the app. */
  cockpitTerminalId: cockpitTerminalIdSchema.optional(),
});

export type FocusResponse = z.infer<typeof focusResponseSchema>;

/** `GET /api/cockpit-terminals/last-activity`: when the user last used each Cockpit Terminal (a typed key or a prompt sent to Claude; output does not count). */
export const cockpitTerminalLastActivityResponseSchema = z.object({
  terminals: z.array(
    z.object({
      cockpitTerminalId: cockpitTerminalIdSchema,
      /** Epoch ms. */
      lastActivityAt: z.number(),
    }),
  ),
});

export type CockpitTerminalLastActivityResponse = z.infer<
  typeof cockpitTerminalLastActivityResponseSchema
>;

/** `GET /api/cockpit-terminals/tail?id=`: the last lines of the terminal's visible screen. */
export const cockpitTerminalTailResponseSchema = z.object({
  lines: z.array(z.string()),
});

export type CockpitTerminalTailResponse = z.infer<
  typeof cockpitTerminalTailResponseSchema
>;

export const sessionEventDeniedBySchema = z.enum([
  "user",
  "hook",
  "classifier",
  "rule",
]);

export type SessionEventDeniedBy = z.infer<typeof sessionEventDeniedBySchema>;

/**
 * Which popover tab a session link belongs to: written in the conversation, handed to a tool, or a
 * page a tool could not read.
 */
export const sessionLinkTabSchema = z.enum([
  "conversation",
  "ai_referenced",
  "failed",
]);

export type SessionLinkTab = z.infer<typeof sessionLinkTabSchema>;

export const sessionLinkKindSchema = z.enum(["pr", "issue", "other"]);

export type SessionLinkKind = z.infer<typeof sessionLinkKindSchema>;

/** `merged` is only ever a pull request's. */
export const githubStateSchema = z.enum(["open", "closed", "merged"]);

export type GithubState = z.infer<typeof githubStateSchema>;

/** A GitHub pull request or issue link's `url` is canonical, whatever sub-page was seen. */
export const sessionLinkSchema = z.object({
  url: z.string(),
  tab: sessionLinkTabSchema,
  kind: sessionLinkKindSchema,
  /** `user` / `assistant` in the conversation tab; the tool name otherwise. */
  source: z.string(),
  /** A title already known from the transcript (a WebSearch result's title). */
  title: z.string().optional(),
  github: z
    .object({
      owner: z.string(),
      repo: z.string(),
      number: z.number().int(),
      /** Looked up only when the links are fetched with `details=1`. */
      title: z.string().optional(),
      /** A state this client does not know leaves the row neutral rather than failing the list. */
      state: githubStateSchema.optional().catch(undefined),
    })
    .optional(),
  /** The linked page's own title, fetched for a link to another site with `details=1`. */
  pageTitle: z.string().optional(),
  /** Present once the page's favicon is cached: the `origin` for `/api/session-links/favicon`. */
  faviconOrigin: z.string().optional(),
  /** In the failed tab, who denied the access; absent when it was tried and failed. */
  deniedBy: sessionEventDeniedBySchema.optional().catch(undefined),
});

export type SessionLink = z.infer<typeof sessionLinkSchema>;

/** `GET /api/cockpit-terminals/links?id=[&details=1]`: newest appearance first. */
export const sessionLinksResponseSchema = z.object({
  links: z.array(sessionLinkSchema),
});

export type SessionLinksResponse = z.infer<typeof sessionLinksResponseSchema>;

/** Which popover tab a session image belongs to: pasted by the user, or returned by a tool. */
export const sessionImageTabSchema = z.enum(["pasted", "ai_referenced"]);

export type SessionImageTab = z.infer<typeof sessionImageTabSchema>;

/** One image in a Claude Session's transcript; its bytes are at `/api/cockpit-terminals/image` under `key`. */
export const sessionImageSchema = z.object({
  key: z.string(),
  tab: sessionImageTabSchema,
  /** The `#N` Claude Code gave a pasted image. */
  pasteNumber: z.number().int().optional(),
  /** `user` for a pasted image; the tool name otherwise. */
  source: z.string(),
  /** The base name of the file the tool read or saved. */
  fileName: z.string().optional(),
  mediaType: z.string(),
  byteLength: z.number().int(),
  /** Epoch ms of the transcript entry. */
  timestamp: z.number().optional(),
});

export type SessionImage = z.infer<typeof sessionImageSchema>;

/** `GET /api/cockpit-terminals/images?id=`: oldest first. */
export const sessionImagesResponseSchema = z.object({
  images: z.array(sessionImageSchema),
});

export type SessionImagesResponse = z.infer<typeof sessionImagesResponseSchema>;

/** One text pasted into a Claude Session; its full text is at `/api/cockpit-terminals/pasted-text` under `key`. */
export const pastedTextSchema = z.object({
  key: z.string(),
  /** The `#N` Claude Code gave the paste. */
  pasteNumber: z.number().int(),
  /** The `+M lines` Claude Code showed for it. */
  lineCount: z.number().int(),
  /** Up to the first two lines, each cut short. */
  preview: z.array(z.string()),
  /** Epoch ms of the prompt it was pasted into. */
  timestamp: z.number(),
});

export type PastedText = z.infer<typeof pastedTextSchema>;

/** `GET /api/cockpit-terminals/pasted-texts?id=`: oldest first. */
export const sessionPastedTextsResponseSchema = z.object({
  pastedTexts: z.array(pastedTextSchema),
});

export type SessionPastedTextsResponse = z.infer<
  typeof sessionPastedTextsResponseSchema
>;

/** Where a task in Claude's task list stands. */
export const sessionTaskStatusSchema = z.enum([
  "pending",
  "in_progress",
  "completed",
]);

export type SessionTaskStatus = z.infer<typeof sessionTaskStatusSchema>;

/** One task in the task list Claude keeps for a Claude Session. */
export const sessionTaskSchema = z.object({
  id: z.string(),
  subject: z.string(),
  /** What Claude shows while the task is in progress, such as "Running the tests". */
  activeForm: z.string().optional(),
  /** A status a newer server adds counts as not yet done. */
  status: sessionTaskStatusSchema.catch("pending"),
});

export type SessionTask = z.infer<typeof sessionTaskSchema>;

/** `GET /api/cockpit-terminals/tasks?id=`: in the order the tasks were created. */
export const sessionTasksResponseSchema = z.object({
  tasks: z.array(sessionTaskSchema),
});

export type SessionTasksResponse = z.infer<typeof sessionTasksResponseSchema>;

/** One commit a Claude Session made, as its repository has it now. */
export const sessionCommitSchema = z.object({
  sha: z.string(),
  shortSha: z.string(),
  subject: z.string(),
  /** The branch the commit was made on, when it is known. */
  branch: z.string().optional(),
  /** Epoch ms of the commit's author time. */
  timestamp: z.number(),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  /** Whether a remote-tracking branch already contains the commit. */
  pushed: z.boolean(),
  /** Whether the commit has more than one parent. */
  merge: z.boolean(),
});

export type SessionCommit = z.infer<typeof sessionCommitSchema>;

/** A pull request a Claude Session created. */
export const sessionPullRequestSchema = z.object({
  number: z.number().int().positive(),
  url: z.string(),
  title: z.string().optional(),
});

export type SessionPullRequest = z.infer<typeof sessionPullRequestSchema>;

/** `GET /api/cockpit-terminals/commits?id=`: in the order the commits were made. */
export const sessionCommitsResponseSchema = z.object({
  commits: z.array(sessionCommitSchema),
  pullRequest: sessionPullRequestSchema.optional(),
});

export type SessionCommitsResponse = z.infer<
  typeof sessionCommitsResponseSchema
>;

/** Where a background task stands: running, ended (with its notice once written), or cut off with its
 * Claude Session. */
export const backgroundTaskPhaseSchema = z.enum([
  "running",
  "ended",
  "disconnected",
]);

/** One background Bash task of a Cockpit Terminal's most recent Claude Session. Times are epoch ms. */
export const backgroundTaskSchema = z.object({
  cockpitTerminalId: z.string(),
  org: z.string(),
  repo: z.string(),
  cwd: z.string(),
  sid: z.string(),
  title: z.string().optional(),
  taskId: z.string(),
  /** A Bash command, or an MCP tool call (`command` is then its `server/tool` name). Older servers send shells only. */
  kind: z.enum(["shell", "mcp"]).default("shell"),
  description: z.string(),
  command: z.string(),
  startedAt: z.number().int().optional(),
  phase: backgroundTaskPhaseSchema,
  endStatus: z.string().optional(),
  exitCode: z.number().int().optional(),
  endedAt: z.number().int().optional(),
  outputModifiedAt: z.number().int().optional(),
  lastLine: z.string().optional(),
  lastLineRepeats: z.number().int().min(0),
});

export type BackgroundTask = z.infer<typeof backgroundTaskSchema>;

/** `GET /api/background-tasks`: launch order per Cockpit Terminal. */
export const backgroundTasksResponseSchema = z.object({
  tasks: z.array(backgroundTaskSchema),
});

export type BackgroundTasksResponse = z.infer<
  typeof backgroundTasksResponseSchema
>;

export const sessionEventKindSchema = z.enum([
  "prompt",
  "read",
  "edit",
  "command",
  "web",
  "search",
  "subagent",
  "skill",
  "tool",
  "interrupt",
  "compaction",
  "thinking",
]);

export type SessionEventKind = z.infer<typeof sessionEventKindSchema>;

export const sessionEventOutcomeSchema = z.enum([
  "ok",
  "failed",
  "denied",
  "interrupted",
]);

export type SessionEventOutcome = z.infer<typeof sessionEventOutcomeSchema>;

/**
 * One thing a Claude Session did. A kind this client does not know is shown as a plain tool call,
 * and an unknown outcome as still running, rather than failing the whole list.
 */
export const sessionEventSchema = z.object({
  at: z.number(),
  kind: sessionEventKindSchema.catch("tool"),
  text: z.string(),
  /** The whole text, sent only when `text` had to be cut to one line. */
  fullText: z.string().optional(),
  tool: z.string().optional(),
  /** The Summary row key: the file path for read/edit, the command group for a command. */
  target: z.string().optional(),
  domains: z.array(z.string()).optional(),
  /** For a shell command, the programs (`curl`, `wget`) that reached `domains`. */
  via: z.array(z.string()).optional(),
  outcome: sessionEventOutcomeSchema.optional().catch(undefined),
  deniedBy: sessionEventDeniedBySchema.optional().catch(undefined),
  durationMs: z.number().optional(),
  preTokens: z.number().optional(),
  postTokens: z.number().optional(),
  /** For a subagent call, the agent whose transcript holds its steps. */
  agentId: z.string().optional(),
});

export type SessionEvent = z.infer<typeof sessionEventSchema>;

/** `GET /api/cockpit-terminals/stats?id=` and `GET /api/cockpit-terminals/subagent-stats?id=&agentId=`:
 * oldest first. */
export const sessionStatsResponseSchema = z.object({
  events: z.array(sessionEventSchema),
});

export type SessionStatsResponse = z.infer<typeof sessionStatsResponseSchema>;

/** One Timeline event that matched a search, with its position among the Timeline's events. */
export const sessionSearchHitSchema = z.object({
  position: z.number(),
  event: sessionEventSchema,
});

export type SessionSearchHit = z.infer<typeof sessionSearchHitSchema>;

/** The hits in one Cockpit Terminal's current Claude Session, newest first. */
export const sessionSearchTerminalSchema = z.object({
  cockpitTerminalId: z.string(),
  hits: z.array(sessionSearchHitSchema),
});

export type SessionSearchTerminal = z.infer<typeof sessionSearchTerminalSchema>;

/** `GET /api/cockpit-terminals/search?q=`: the newest conversation first. */
export const sessionSearchResponseSchema = z.object({
  terminals: z.array(sessionSearchTerminalSchema),
});

export const conversationItemKindSchema = z.enum([
  "prompt",
  "assistant_text",
  "tool_use",
  "tool_result",
  "compact",
]);

export type ConversationItemKind = z.infer<typeof conversationItemKindSchema>;

/**
 * One entry of a Claude Session's conversation as its transcript recorded it, with images left out
 * and long text cut. A kind this client does not know is shown as a tool result.
 */
export const conversationItemSchema = z.object({
  kind: conversationItemKindSchema.catch("tool_result"),
  /** For a tool call, a one-line summary of what it was given. */
  text: z.string(),
  tool: z.string().optional(),
  /** How many images were left out. */
  images: z.number().optional(),
  at: z.number().optional(),
});

export type ConversationItem = z.infer<typeof conversationItemSchema>;

/**
 * `GET /api/cockpit-terminals/history?id=&before=&limit=`: one page, oldest first, and where the next
 * older page ends (null once the page reaches the first entry).
 */
export const cockpitTerminalHistoryResponseSchema = z.object({
  items: z.array(conversationItemSchema),
  nextBefore: z.number().nullable(),
});

export type CockpitTerminalHistoryResponse = z.infer<
  typeof cockpitTerminalHistoryResponseSchema
>;

// ---- REST（save / restore）----

export const sessionsSaveResponseSchema = z.object({
  saved: z.number().int().min(0),
  /** Names of windows skipped because the claude sid could not be detected. */
  skipped: z.array(z.string()),
  path: z.string(),
});

export type SessionsSaveResponse = z.infer<typeof sessionsSaveResponseSchema>;

export const sessionsRestoreRequestSchema = z.object({
  /** Filename within the saves directory (defaults to last.tsv when omitted). */
  file: z.string().min(1).optional(),
});

export type SessionsRestoreRequest = z.infer<
  typeof sessionsRestoreRequestSchema
>;

export const sessionsRestoreResponseSchema = z.object({
  restored: z.number().int().min(0),
  /** Warnings such as when a window was created but claude was not started (e.g. the sid is not a UUID). */
  warnings: z.array(z.string()),
  /** Backup written by the automatic save before kill (null if there was nothing to save). */
  backupPath: z.string().nullable(),
});

export type SessionsRestoreResponse = z.infer<
  typeof sessionsRestoreResponseSchema
>;
