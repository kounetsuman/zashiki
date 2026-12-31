import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  DEFAULT_DASHBOARD_SETTINGS,
  DEFAULT_FILE_SIZE_LIMITS,
  DEFAULT_FOOTER_THRESHOLDS,
  DEFAULT_NOTIFICATION_SETTINGS,
} from "./config.js";
import {
  backgroundTaskPhaseSchema,
  backgroundTasksResponseSchema,
  canRestartCockpitTerminal,
  claudeSessionId,
  clientMessageSchema,
  cockpitTerminalHistoryResponseSchema,
  cockpitTerminalIdSchema,
  cockpitTerminalInfoSchema,
  cockpitTerminalLastActivityResponseSchema,
  cockpitTerminalTailResponseSchema,
  focusRequestSchema,
  focusResponseSchema,
  hookEventKindSchema,
  hookEventRequestSchema,
  isClaudeRunning,
  serverMessageSchema,
  sessionCommitsResponseSchema,
  sessionImagesResponseSchema,
  sessionLinksResponseSchema,
  sessionPastedTextsResponseSchema,
  sessionSearchResponseSchema,
  sessionStatsResponseSchema,
  sessionTasksResponseSchema,
  sessionUsageSchema,
  termIdSchema,
} from "./protocol.js";

describe("claudeSessionId", () => {
  it("returns the sid verbatim when present", () => {
    expect(
      claudeSessionId({ sid: "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f" }),
    ).toBe("0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f");
  });

  it("returns null when the sid is missing/empty (the caller disables the menu)", () => {
    expect(claudeSessionId({})).toBeNull();
    expect(claudeSessionId({ sid: undefined })).toBeNull();
    expect(claudeSessionId({ sid: "" })).toBeNull();
  });
});

describe("termIdSchema", () => {
  it("accepts the UUID format", () => {
    expect(
      termIdSchema.safeParse("c0a8012e-1111-4222-8333-444455556666").success,
    ).toBe(true);
  });
  it("allows only alphanumerics and hyphens (because it is embedded in a server session name)", () => {
    expect(termIdSchema.safeParse("abc_def").success).toBe(false);
    expect(termIdSchema.safeParse("a b").success).toBe(false);
    expect(termIdSchema.safeParse("a:b").success).toBe(false);
    expect(termIdSchema.safeParse("").success).toBe(false);
    expect(termIdSchema.safeParse("-leading").success).toBe(false);
    expect(termIdSchema.safeParse("a".repeat(65)).success).toBe(false);
  });
});

describe("cockpitTerminalIdSchema", () => {
  it("accepts the legacy @N form", () => {
    expect(cockpitTerminalIdSchema.safeParse("@0").success).toBe(true);
    expect(cockpitTerminalIdSchema.safeParse("@42").success).toBe(true);
  });

  it("accepts an owned UUID", () => {
    // The owned backend's cockpitTerminalId is a SessionRegistry UUID. Rejecting it here would
    // discard the entire state.sync originating from owned, so new/restored cockpit terminals would never appear in the list.
    expect(
      cockpitTerminalIdSchema.safeParse("0954e103-14ff-4406-bc6c-325449ef07ba")
        .success,
    ).toBe(true);
  });

  it("rejects separator characters, empty, and a bare @", () => {
    expect(cockpitTerminalIdSchema.safeParse("work:1").success).toBe(false);
    expect(cockpitTerminalIdSchema.safeParse("@").success).toBe(false);
    expect(cockpitTerminalIdSchema.safeParse("").success).toBe(false);
    expect(cockpitTerminalIdSchema.safeParse("a b").success).toBe(false);
  });
});

describe("cockpitTerminalInfoSchema", () => {
  it("accepts CockpitTerminalInfo (state includes unknown)", () => {
    const info = {
      cockpitTerminalId: "@3",
      name: "zashiki",
      org: "kilo",
      repo: "zashiki",
      state: "unknown",
      title: null,
      active: true,
    };
    expect(cockpitTerminalInfoSchema.parse(info)).toEqual(info);
  });
  it("accepts the watching state (open tasks remain after the turn)", () => {
    const info = {
      cockpitTerminalId: "@3",
      name: "zashiki",
      org: "kilo",
      repo: "zashiki",
      state: "watching",
      title: null,
      active: true,
    };
    expect(cockpitTerminalInfoSchema.parse(info)).toEqual(info);
  });
  it("optionally accepts cwd (locates the terminal's repo)", () => {
    const info = {
      cockpitTerminalId: "@3",
      name: "zashiki",
      org: "kilo",
      repo: "client",
      cwd: "/ws/kilo/zashiki/packages/client",
      state: "idle",
      title: null,
      active: true,
    };
    expect(cockpitTerminalInfoSchema.parse(info)).toEqual(info);
  });
  it("optionally accepts sid (the key for a custom title)", () => {
    const info = {
      cockpitTerminalId: "@3",
      name: "zashiki",
      org: "kilo",
      repo: "zashiki",
      state: "idle",
      title: null,
      sid: "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f",
      active: true,
    };
    expect(cockpitTerminalInfoSchema.parse(info)).toEqual(info);
  });
  it("optionally accepts the startup step of a starting terminal", () => {
    for (const startupStep of ["shell", "claude", "connect"] as const) {
      const info = {
        cockpitTerminalId: "@3",
        name: "zashiki",
        org: "kilo",
        repo: "zashiki",
        state: "starting",
        title: null,
        active: true,
        startupStep,
      };
      expect(cockpitTerminalInfoSchema.parse(info)).toEqual(info);
    }
    expect(
      cockpitTerminalInfoSchema.safeParse({
        cockpitTerminalId: "@3",
        name: "x",
        org: "",
        repo: "x",
        state: "starting",
        title: null,
        active: true,
        startupStep: "ready",
      }).success,
    ).toBe(false);
  });
  it("optionally accepts the subagent batch progress", () => {
    const info = {
      cockpitTerminalId: "@3",
      name: "zashiki",
      org: "kilo",
      repo: "zashiki",
      state: "running",
      title: null,
      active: true,
      subagentProgress: {
        done: 3,
        total: 8,
        quiet: [
          { label: "Fix the tests", quietSince: 1_700_000_000_000 },
          { quietSince: 1 },
        ],
      },
    };
    expect(cockpitTerminalInfoSchema.parse(info)).toEqual(info);
    expect(
      cockpitTerminalInfoSchema.parse({
        ...info,
        subagentProgress: { done: 0, total: 1 },
      }).subagentProgress,
    ).toEqual({ done: 0, total: 1, quiet: [] });
  });
  it("optionally accepts what a waiting terminal waits on", () => {
    const info = {
      cockpitTerminalId: "@3",
      name: "zashiki",
      org: "kilo",
      repo: "zashiki",
      state: "waiting_input",
      title: null,
      active: true,
    };
    for (const pendingPrompt of [
      { kind: "approval", tool: "Bash", target: "pnpm add -D vitest" },
      { kind: "approval", tool: "mcp__x__y" },
      { kind: "question", text: "Table or cards?" },
    ]) {
      expect(
        cockpitTerminalInfoSchema.parse({ ...info, pendingPrompt }),
      ).toEqual({
        ...info,
        pendingPrompt,
      });
    }
    expect(
      cockpitTerminalInfoSchema.safeParse({
        ...info,
        pendingPrompt: { kind: "question" },
      }).success,
    ).toBe(false);
  });
  it("rejects an unknown state", () => {
    expect(
      cockpitTerminalInfoSchema.safeParse({
        cockpitTerminalId: "@3",
        name: "x",
        org: "",
        repo: "x",
        state: "sleeping",
        title: null,
        active: false,
      }).success,
    ).toBe(false);
  });
  // Wire parity with the Rust server's CockpitTerminalInfo (crates/zashiki-server/src/protocol.rs).
  it("accepts the transcript-derived usage footer material", () => {
    const info = {
      cockpitTerminalId: "@1",
      name: "repo",
      org: "o",
      repo: "repo",
      state: "running",
      title: null,
      active: true,
      model: "claude-opus-4-8",
      usage: {
        turnTokens: 1200,
        sessionTokens: 3400000,
        subagentTokens: 2100000,
        turnStartedAt: 1700000000000,
        sessionStartedAt: 1699999000000,
      },
    };
    expect(cockpitTerminalInfoSchema.parse(info)).toEqual(info);
  });

  it("accepts a model with no usage (a terminal before its first reply)", () => {
    const info = {
      cockpitTerminalId: "@1",
      name: "repo",
      org: "o",
      repo: "repo",
      state: "idle",
      title: null,
      active: true,
      model: "claude-opus-5[1m]",
    };
    expect(cockpitTerminalInfoSchema.parse(info)).toEqual(info);
  });

  it("accepts usage with no model (old server, or neither source knows it)", () => {
    const usage = {
      turnTokens: 0,
      sessionTokens: 0,
      subagentTokens: 0,
      turnStartedAt: 1700000000000,
      sessionStartedAt: 1700000000000,
    };
    expect(sessionUsageSchema.parse(usage)).toEqual(usage);
  });

  it("reads a server that reports no subagent total as zero", () => {
    const usage = {
      turnTokens: 0,
      sessionTokens: 0,
      turnStartedAt: 1700000000000,
      sessionStartedAt: 1700000000000,
    };
    expect(sessionUsageSchema.parse(usage).subagentTokens).toBe(0);
  });

  it("carries the totals from before the last compaction", () => {
    const usage = {
      turnTokens: 0,
      sessionTokens: 0,
      subagentTokens: 0,
      turnStartedAt: 1700000000000,
      sessionStartedAt: 1700000000000,
      beforeCompaction: {
        sessionTokens: 120_600_000,
        subagentTokens: 84_600_000,
        elapsedMs: 3_600_000,
      },
    };
    expect(sessionUsageSchema.parse(usage)).toEqual(usage);
  });
});

describe("canRestartCockpitTerminal", () => {
  const uuid = "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f";

  it("allows restarting an exited terminal whose id is a Claude session id", () => {
    expect(
      canRestartCockpitTerminal({ cockpitTerminalId: uuid, state: "exited" }),
    ).toBe(true);
  });

  it("allows restarting a terminal that fell through to a bare shell", () => {
    expect(
      canRestartCockpitTerminal({
        cockpitTerminalId: uuid,
        state: "no_claude",
      }),
    ).toBe(true);
  });

  it("refuses a live terminal", () => {
    expect(
      canRestartCockpitTerminal({ cockpitTerminalId: uuid, state: "idle" }),
    ).toBe(false);
  });

  it("refuses an exited terminal with a synthetic id, which has no conversation to resume", () => {
    expect(
      canRestartCockpitTerminal({
        cockpitTerminalId: "shell:0:work",
        state: "exited",
      }),
    ).toBe(false);
  });
});

describe("isClaudeRunning", () => {
  it.each(["exited", "no_claude"] as const)("is false once %s", (state) => {
    expect(isClaudeRunning(state)).toBe(false);
  });

  it.each([
    "waiting_input",
    "running",
    "running_bg_agent",
    "idle",
    "watching",
    "starting",
    "unknown",
  ] as const)("is true while %s", (state) => {
    expect(isClaudeRunning(state)).toBe(true);
  });
});

describe("clientMessageSchema", () => {
  const termId = "c0a8012e-1111-4222-8333-444455556666";
  it.each([
    [{ t: "term.open", termId, cols: 80, rows: 24 }],
    [{ t: "term.open", termId, cockpitTerminalId: "@1", cols: 80, rows: 24 }],
    [{ t: "term.resize", termId, cols: 120, rows: 40 }],
    [{ t: "term.select", termId, cockpitTerminalId: "@2" }],
    [{ t: "term.close", termId }],
    [{ t: "cockpitTerminal.new", org: "kilo" }],
    [{ t: "cockpitTerminal.new", org: "kilo", termId }],
    [{ t: "cockpitTerminal.new", org: "kilo", cols: 200, rows: 50 }],
    [
      {
        t: "cockpitTerminal.new",
        org: "kilo",
        resumeSid: "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f",
      },
    ],
    [{ t: "cockpitTerminal.new", org: "kilo", claudeArgs: ["--chrome"] }],
    [{ t: "cockpitTerminal.new", org: "kilo", claudeArgs: [] }],
    [{ t: "cockpitTerminal.close", cockpitTerminalId: "@5" }],
    [
      {
        t: "cockpitTerminal.restartWithOptions",
        cockpitTerminalId: "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f",
        claudeArgs: ["--model", "opus"],
      },
    ],
    [
      {
        t: "cockpitTerminal.restartWithOptions",
        cockpitTerminalId: "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f",
        claudeArgs: [],
        termId,
      },
    ],
    [
      {
        t: "cockpitTerminal.restart",
        cockpitTerminalId: "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f",
      },
    ],
    [
      {
        t: "cockpitTerminal.restart",
        cockpitTerminalId: "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f",
        termId,
      },
    ],
    [
      {
        t: "cockpitTerminal.restart",
        cockpitTerminalId: "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f",
        cols: 200,
        rows: 50,
      },
    ],
    [{ t: "cockpitTerminal.reorder", order: ["@1", "@5"] }],
    [{ t: "state.refresh" }],
    [{ t: "config.update", language: "ja" }],
    [{ t: "config.update", language: "en" }],
    [{ t: "config.setAccountUsage", enabled: true }],
    [{ t: "config.setAccountUsage", enabled: false }],
    [{ t: "config.setMemoEnabled", enabled: true }],
    [{ t: "config.setMemoEnabled", enabled: false }],
    [{ t: "config.setEditor", editor: "code -w" }],
    [{ t: "config.setEditor", editor: "" }],
    [{ t: "config.setPhotoFolder", photoFolder: "~/Pictures" }],
    [{ t: "config.setLaunchPresets", launchPresets: [] }],
    [
      {
        t: "config.setLaunchPresets",
        launchPresets: [{ name: "Chrome", args: "--chrome" }],
      },
    ],
    [
      {
        t: "config.setFooterThresholds",
        footerThresholds: DEFAULT_FOOTER_THRESHOLDS,
      },
    ],
    [
      {
        t: "config.setNotifications",
        notifications: DEFAULT_NOTIFICATION_SETTINGS,
      },
    ],
    [{ t: "config.setDashboard", dashboard: DEFAULT_DASHBOARD_SETTINGS }],
    [
      {
        t: "config.setDashboard",
        dashboard: {
          url: "file:///Users/me/board.html",
          showOn: "both",
          frequency: "once_per_day",
        },
      },
    ],
    [
      {
        t: "config.setFileSizeLimits",
        fileSizeLimits: DEFAULT_FILE_SIZE_LIMITS,
      },
    ],
    [
      {
        t: "config.setFileSizeLimits",
        fileSizeLimits: { confirmBytes: 1_048_576, maxBytes: 2_097_152 },
      },
    ],
    [{ t: "config.setLogFileMaxMb", logFileMaxMb: 12 }],
    [{ t: "config.setServerLogEnabled", enabled: false }],
    [{ t: "config.setServerLogEnabled", enabled: true }],
    [{ t: "config.setOperationsLogEnabled", enabled: false }],
    [{ t: "config.setOperationsLogEnabled", enabled: true }],
    [
      {
        t: "log.report",
        records: [{ agoMs: 5, entry: { kind: "error", message: "x" } }],
        dropped: 2,
      },
    ],
    [{ t: "update.check" }],
    [{ t: "update.perform" }],
    [{ t: "account.refresh", restartSessions: true }],
    [{ t: "account.refresh", restartSessions: false }],
    [{ t: "account.login" }],
    [{ t: "account.logout" }],
    [{ t: "runtime.query" }],
    [{ t: "runtime.update" }],
  ])("accepts: %j", (msg) => {
    expect(clientMessageSchema.parse(msg)).toEqual(msg);
  });

  it.each([
    [{ t: "term.open", termId }], // cols/rows missing
    [{ t: "term.open", termId, cols: 0, rows: 24 }], // cols out of range
    [{ t: "term.open", termId, cols: 80.5, rows: 24 }], // non-integer
    [{ t: "term.select", termId, cockpitTerminalId: "work:1" }], // invalid cockpitTerminalId format (separator character)
    [{ t: "state.sync", cockpitTerminals: [], orgs: [] }], // server→client message
    [{ t: "config.update", language: "fr" }], // unsupported language
    [{ t: "config.update" }], // language missing
    [{ t: "config.setAccountUsage" }], // enabled missing
    [{ t: "config.setAccountUsage", enabled: "yes" }], // enabled not a boolean
    [{ t: "config.setMemoEnabled" }], // enabled missing
    [{ t: "config.setMemoEnabled", enabled: "yes" }], // enabled not a boolean
    [{ t: "config.setServerLogEnabled" }], // enabled missing
    [{ t: "config.setServerLogEnabled", enabled: "off" }], // enabled not a boolean
    [{ t: "config.setOperationsLogEnabled" }], // enabled missing
    [{ t: "config.setOperationsLogEnabled", enabled: 0 }], // enabled not a boolean
    [{ t: "config.setEditor" }], // editor missing
    [{ t: "config.setEditor", editor: 1 }], // editor not a string
    [{ t: "config.setPhotoFolder" }], // photoFolder missing
    [{ t: "config.setLaunchPresets" }], // launchPresets missing
    [{ t: "config.setLaunchPresets", launchPresets: [{ name: "Chrome" }] }], // a preset without its options
    [{ t: "cockpitTerminal.new", org: "kilo", claudeArgs: "--chrome" }], // claudeArgs not a list
    [
      {
        t: "cockpitTerminal.new",
        org: "kilo",
        claudeArgs: Array(65).fill("a"),
      },
    ], // too many claudeArgs
    [{ t: "cockpitTerminal.new", org: "kilo", claudeArgs: ["x".repeat(1025)] }], // a claudeArg too long
    [{ t: "cockpitTerminal.restartWithOptions", cockpitTerminalId: "@5" }], // claudeArgs missing
    [
      {
        t: "cockpitTerminal.restartWithOptions",
        cockpitTerminalId: "@5",
        claudeArgs: Array(65).fill("a"),
      },
    ], // too many claudeArgs
    [{ t: "account.refresh" }], // restartSessions missing
    [{ t: "account.refresh", restartSessions: "yes" }], // restartSessions not a boolean
    [{ t: "nope" }],
    ["hello"],
    [null],
  ])("rejects: %j", (msg) => {
    expect(clientMessageSchema.safeParse(msg).success).toBe(false);
  });
});

describe("serverMessageSchema", () => {
  it.each([
    [
      {
        t: "state.sync",
        cockpitTerminals: [
          {
            cockpitTerminalId: "@1",
            name: "zashiki",
            org: "kilo",
            repo: "zashiki",
            state: "running",
            title: "issue #5 を実装して",
            active: true,
          },
        ],
        orgs: ["kilo"],
        orgColors: { kilo: "#7aa2f7" },
        orgAliases: { kilo: "Kilo Team" },
      },
    ],
    [
      // owned: a state.sync whose cockpitTerminalId is a UUID is also accepted in full (rejecting it
      // would make decodeServerMessage discard the entire message, so new/restored cockpit terminals would not appear in the list).
      {
        t: "state.sync",
        cockpitTerminals: [
          {
            cockpitTerminalId: "0954e103-14ff-4406-bc6c-325449ef07ba",
            name: "initech",
            org: "initech",
            repo: "initech",
            state: "no_claude",
            title: null,
            active: true,
            runningSubagents: 0,
          },
        ],
        orgs: ["acme", "globex", "initech"],
        orgColors: {},
        orgAliases: {},
      },
    ],
    [
      {
        t: "state.sync",
        cockpitTerminals: [],
        orgs: [],
        orgColors: {},
        orgAliases: {},
        accountLimits: {
          fiveHour: { usedPercent: 42, resetsAt: 1700010000000 },
          week: { usedPercent: 61 },
          capturedAt: 1700010050000,
        },
      },
    ],
    [
      {
        t: "term.reconnect",
        termIds: ["c0a8012e-1111-4222-8333-444455556666"],
      },
    ],
    [{ t: "notify", kind: "waiting", cockpitTerminalId: "@1", title: "x" }],
    [{ t: "notify", kind: "done", cockpitTerminalId: "@2", title: "" }],
    [
      {
        t: "notify",
        kind: "subagent_start",
        cockpitTerminalId: "@1",
        title: "a",
      },
    ],
    [
      {
        t: "notify",
        kind: "subagent_end",
        cockpitTerminalId: "@1",
        title: "a",
      },
    ],
    [{ t: "notify", kind: "shell_start", cockpitTerminalId: "@2", title: "b" }],
    [{ t: "notify", kind: "shell_end", cockpitTerminalId: "@2", title: "b" }],
    [{ t: "select", cockpitTerminalId: "@3" }],
    [
      {
        t: "select",
        cockpitTerminalId: "0954e103-14ff-4406-bc6c-325449ef07ba",
      },
    ],
    [{ t: "error", code: "work_not_found", message: "work session not found" }],
    [
      {
        t: "config.sync",
        notifySound: true,
        updateCheck: true,
        language: "ja",
        accountUsage: true,
        memoEnabled: true,
        editor: "cursor -g",
        footerThresholds: DEFAULT_FOOTER_THRESHOLDS,
        notifications: DEFAULT_NOTIFICATION_SETTINGS,
        dashboard: DEFAULT_DASHBOARD_SETTINGS,
        fileSizeLimits: DEFAULT_FILE_SIZE_LIMITS,
        logFileMaxMb: 10,
        serverLogEnabled: true,
        operationsLogEnabled: true,
        photoFolder: "~/Downloads",
        launchPresets: [],
      },
    ],
    [
      {
        t: "config.sync",
        notifySound: false,
        updateCheck: false,
        language: null,
        accountUsage: false,
        memoEnabled: false,
        editor: null,
        footerThresholds: {
          usagePercent: {
            warn: { enabled: true, value: 40 },
            high: { enabled: false, value: 75 },
            crit: { enabled: true, value: 88 },
          },
          sessionTokens: {
            warn: { enabled: true, value: 1_500_000 },
            crit: { enabled: true, value: 3_000_000 },
          },
          elapsedMs: { crit: { enabled: false, value: 86_400_000 } },
        },
        notifications: {
          enabled: false,
          categories: {
            waiting: { notify: false, sound: false, soundType: "descend" },
            done: { notify: true, sound: false, soundType: "chime" },
            subagentStart: { notify: true, sound: true, soundType: "marimba" },
            subagentEnd: { notify: false, sound: false, soundType: "pong" },
            shellStart: { notify: true, sound: false, soundType: "tick" },
            shellEnd: { notify: false, sound: true, soundType: "bell" },
          },
          maxVisibleToasts: 7,
        },
        dashboard: {
          url: "https://dash.example/board",
          showOn: "wake",
          frequency: "once_per_day",
        },
        fileSizeLimits: { confirmBytes: 5_242_880, maxBytes: 52_428_800 },
        logFileMaxMb: 10,
        serverLogEnabled: false,
        operationsLogEnabled: false,
        photoFolder: "~/Pictures/In box",
        launchPresets: [{ name: "Chrome", args: "--chrome" }],
      },
    ],
    [{ t: "update.check.result", status: "available", version: "0.2.0" }],
    [{ t: "update.status", state: "running", detail: null }],
    [{ t: "update.status", state: "relaunching", detail: null }],
    [{ t: "update.status", state: "opened", detail: null }],
    [{ t: "update.status", state: "failed", detail: "boom" }],
    [{ t: "memo.sync", text: "# Memo\n- todo\n" }],
    [
      {
        t: "photos.sync",
        folder: "~/Downloads",
        photos: [
          { name: "IMG_1.HEIC", arrivedMs: 1_700_000_000_123, arrived: true },
        ],
      },
    ],
    [{ t: "account.status", loggedIn: true, email: "user@example.com" }],
    [{ t: "account.status", loggedIn: false, email: null }],
    [
      {
        t: "runtime.info",
        installs: [
          {
            method: "native",
            path: "/Users/x/.local/share/claude/versions/2.1.236",
            version: "2.1.236",
            isActive: true,
          },
          {
            method: "npm_global",
            path: "/opt/node/bin/claude",
            version: null,
            isActive: false,
          },
        ],
      },
    ],
    [{ t: "runtime.update.status", state: "running", detail: null }],
    [{ t: "runtime.update.status", state: "done", detail: null }],
    [{ t: "runtime.update.status", state: "unsupported", detail: null }],
    [{ t: "runtime.update.status", state: "failed", detail: "boom" }],
  ])("accepts: %j", (msg) => {
    expect(serverMessageSchema.parse(msg)).toEqual(msg);
  });

  it("defaults omitted runtime.info installs to empty (compatible with old servers)", () => {
    expect(serverMessageSchema.parse({ t: "runtime.info" })).toEqual({
      t: "runtime.info",
      installs: [],
    });
  });

  it("defaults omitted account.status loggedIn/email off (compatible with old servers)", () => {
    expect(serverMessageSchema.parse({ t: "account.status" })).toEqual({
      t: "account.status",
      loggedIn: false,
      email: null,
    });
  });

  it("defaults omitted config.sync updateCheck/language/accountUsage/memoEnabled/editor/footerThresholds/notifications/dashboard/fileSizeLimits/serverLogEnabled/operationsLogEnabled/photoFolder/launchPresets (compatible with old servers)", () => {
    expect(
      serverMessageSchema.parse({
        t: "config.sync",
        notifySound: true,
      }),
    ).toEqual({
      t: "config.sync",
      notifySound: true,
      updateCheck: true,
      language: null,
      accountUsage: false,
      memoEnabled: false,
      editor: null,
      footerThresholds: DEFAULT_FOOTER_THRESHOLDS,
      notifications: DEFAULT_NOTIFICATION_SETTINGS,
      dashboard: DEFAULT_DASHBOARD_SETTINGS,
      fileSizeLimits: DEFAULT_FILE_SIZE_LIMITS,
      logFileMaxMb: 10,
      serverLogEnabled: true,
      operationsLogEnabled: true,
      photoFolder: "~/Downloads",
      launchPresets: [],
    });
  });

  it("defaults omitted photos.sync folder/photos (compatible with old servers)", () => {
    expect(serverMessageSchema.parse({ t: "photos.sync" })).toEqual({
      t: "photos.sync",
      folder: "~/Downloads",
      photos: [],
    });
  });

  it("defaults omitted memo.sync text to empty (compatible with old servers)", () => {
    expect(serverMessageSchema.parse({ t: "memo.sync" })).toEqual({
      t: "memo.sync",
      text: "",
    });
  });

  it.each([
    [{ t: "notify", kind: "other", cockpitTerminalId: "@1", title: "x" }],
    [{ t: "select" }], // cockpitTerminalId missing
    [{ t: "select", cockpitTerminalId: "work:1" }], // invalid cockpitTerminalId format
    [{ t: "term.open", termId: "abc", cols: 80, rows: 24 }], // client→server message
    [{ t: "error", code: "x" }], // message missing
    [{ t: "config.sync" }], // notifySound missing
    [{ t: "config.sync", notifySound: "yes" }], // wrong type
  ])("rejects: %j", (msg) => {
    expect(serverMessageSchema.safeParse(msg).success).toBe(false);
  });
});

describe("focus request/response (POST /api/focus)", () => {
  it("accepts a focus request with sid and/or cwd, and an empty one", () => {
    expect(focusRequestSchema.safeParse({ sid: "abc" }).success).toBe(true);
    expect(focusRequestSchema.safeParse({ cwd: "/repos/a" }).success).toBe(
      true,
    );
    expect(focusRequestSchema.safeParse({}).success).toBe(true);
  });

  it("accepts a resolved response carrying the cockpitTerminalId and an unresolved one", () => {
    expect(
      focusResponseSchema.parse({ resolved: true, cockpitTerminalId: "@1" }),
    ).toEqual({ resolved: true, cockpitTerminalId: "@1" });
    expect(focusResponseSchema.parse({ resolved: false })).toEqual({
      resolved: false,
    });
  });

  it("rejects a response with a malformed cockpitTerminalId", () => {
    expect(
      focusResponseSchema.safeParse({
        resolved: true,
        cockpitTerminalId: "work:1",
      }).success,
    ).toBe(false);
  });
});

describe("termAckSchema (client→server flow-control ACK)", () => {
  it("accepts term.ack (bytes 0 is the signal to enable ACK)", () => {
    expect(
      clientMessageSchema.safeParse({ t: "term.ack", termId: "abc", bytes: 0 })
        .success,
    ).toBe(true);
    expect(
      clientMessageSchema.safeParse({
        t: "term.ack",
        termId: "abc",
        bytes: 65536,
      }).success,
    ).toBe(true);
  });
  it("rejects negative, non-integer, and excessive values", () => {
    expect(
      clientMessageSchema.safeParse({ t: "term.ack", termId: "abc", bytes: -1 })
        .success,
    ).toBe(false);
    expect(
      clientMessageSchema.safeParse({
        t: "term.ack",
        termId: "abc",
        bytes: 1.5,
      }).success,
    ).toBe(false);
    expect(
      clientMessageSchema.safeParse({
        t: "term.ack",
        termId: "abc",
        bytes: 2_000_000_000,
      }).success,
    ).toBe(false);
  });
});

describe("hooks integration messages", () => {
  it("accepts hooks.register / hooks.unregister from the client", () => {
    expect(clientMessageSchema.safeParse({ t: "hooks.register" }).success).toBe(
      true,
    );
    expect(
      clientMessageSchema.safeParse({ t: "hooks.unregister" }).success,
    ).toBe(true);
  });

  /**
   * The kinds the server registers with Claude Code are the kinds it can be sent, so the Zod mirror
   * has to list exactly those. Reading the Rust source is what makes adding a hook on one side fail
   * here rather than silently.
   */
  it("mirrors every hook kind the server registers", () => {
    const claudeSettings = readFileSync(
      fileURLToPath(
        new URL(
          "../../../crates/zashiki-server/src/claude_settings.rs",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    const events = claudeSettings.slice(
      claudeSettings.indexOf("const EVENTS"),
      claudeSettings.indexOf("];", claudeSettings.indexOf("const EVENTS")),
    );
    const registered = [
      ...events.matchAll(/\(\s*"[^"]+",\s*"([^"]+)"\s*\)/g),
    ].map((m) => m[1]);
    expect(registered.length).toBeGreaterThan(0);
    expect([...new Set(registered)].sort()).toEqual(
      [...hookEventKindSchema.options].sort(),
    );
  });

  it("accepts a subagent_end carrying the agent that finished", () => {
    const parsed = hookEventRequestSchema.safeParse({
      kind: "subagent_end",
      sid: "579fa8cf-4901-45cb-b9ec-17e229231a37",
      agent_id: "a374587f5bbaaf161",
    });
    expect(parsed.success).toBe(true);
  });

  it("parses hooks.status and defaults its booleans off for old servers", () => {
    const full = serverMessageSchema.safeParse({
      t: "hooks.status",
      hooksRegistered: true,
      statusLineRegistered: false,
      statusLineConflict: true,
    });
    expect(full.success).toBe(true);
    const bare = serverMessageSchema.parse({ t: "hooks.status" });
    expect(bare).toEqual({
      t: "hooks.status",
      hooksRegistered: false,
      statusLineRegistered: false,
      statusLineConflict: false,
    });
  });
});

describe("cockpit terminal REST responses", () => {
  it("parses the server's last-activity body", () => {
    const body = {
      terminals: [{ cockpitTerminalId: "@1", lastActivityAt: 1700000000000 }],
    };
    expect(cockpitTerminalLastActivityResponseSchema.parse(body)).toEqual(body);
  });

  it("parses the tail body", () => {
    expect(
      cockpitTerminalTailResponseSchema.parse({ lines: ["a", ""] }),
    ).toEqual({ lines: ["a", ""] });
  });

  it("parses the links body the server sends", () => {
    const body = {
      links: [
        {
          url: "https://github.com/o/r/pull/7",
          tab: "conversation",
          kind: "pr",
          source: "user",
          github: { owner: "o", repo: "r", number: 7 },
        },
        {
          url: "https://www.rust-lang.org/",
          tab: "ai_referenced",
          kind: "other",
          source: "WebSearch",
          title: "Rust Lang",
        },
        {
          url: "https://blocked.example/",
          tab: "failed",
          kind: "other",
          source: "WebFetch",
          deniedBy: "hook",
        },
      ],
    };
    expect(sessionLinksResponseSchema.parse(body)).toEqual(body);
  });

  it("parses the images body the server sends", () => {
    const body = {
      images: [
        {
          key: "u1:0",
          tab: "pasted",
          pasteNumber: 1,
          source: "user",
          mediaType: "image/png",
          byteLength: 8,
          timestamp: 1797570675021,
        },
        {
          key: "u2:0",
          tab: "ai_referenced",
          source: "Read",
          fileName: "before.png",
          mediaType: "image/jpeg",
          byteLength: 6,
        },
      ],
    };
    expect(sessionImagesResponseSchema.parse(body)).toEqual(body);
  });

  it("parses the pasted texts body the server sends", () => {
    const body = {
      pastedTexts: [
        {
          key: "1797570675021:2",
          pasteNumber: 2,
          lineCount: 33,
          preview: ["first line", "second line"],
          timestamp: 1797570675021,
        },
        {
          key: "1797570680000:3",
          pasteNumber: 3,
          lineCount: 0,
          preview: [],
          timestamp: 1797570680000,
        },
      ],
    };
    expect(sessionPastedTextsResponseSchema.parse(body)).toEqual(body);
  });

  it("rejects a pasted text without its number", () => {
    expect(() =>
      sessionPastedTextsResponseSchema.parse({
        pastedTexts: [{ key: "1:1", lineCount: 1, preview: [], timestamp: 1 }],
      }),
    ).toThrow();
  });

  it("parses the tasks body the server sends", () => {
    const body = {
      tasks: [
        { id: "1", subject: "Read", status: "completed" },
        {
          id: "2",
          subject: "Write",
          activeForm: "Writing",
          status: "in_progress",
        },
        { id: "todo-3", subject: "Test", status: "pending" },
      ],
    };
    expect(sessionTasksResponseSchema.parse(body)).toEqual(body);
  });

  it("keeps a task whose status a newer server added, as pending", () => {
    const parsed = sessionTasksResponseSchema.parse({
      tasks: [{ id: "1", subject: "Read", status: "blocked" }],
    });
    expect(parsed.tasks).toEqual([
      { id: "1", subject: "Read", status: "pending" },
    ]);
  });

  it("rejects a task without its subject", () => {
    expect(() =>
      sessionTasksResponseSchema.parse({
        tasks: [{ id: "1", status: "pending" }],
      }),
    ).toThrow();
  });

  it("parses the commits body the server sends", () => {
    const body = {
      commits: [
        {
          sha: "1a2b3c4d5e6f",
          shortSha: "1a2b3c4",
          subject: "Add the commits button",
          branch: "feature/commits",
          timestamp: 1_766_000_000_000,
          added: 12,
          removed: 3,
          pushed: true,
          merge: false,
        },
        {
          sha: "5d6e7f8a9b0c",
          shortSha: "5d6e7f8",
          subject: "Fix a typo",
          timestamp: 1_766_000_060_000,
          added: 1,
          removed: 1,
          pushed: false,
          merge: true,
        },
      ],
      pullRequest: {
        number: 7,
        url: "https://github.com/o/r/pull/7",
        title: "Add commits",
      },
    };
    expect(sessionCommitsResponseSchema.parse(body)).toEqual(body);
    expect(sessionCommitsResponseSchema.parse({ commits: [] })).toEqual({
      commits: [],
    });
  });

  it("rejects a commit without whether it was pushed or is a merge", () => {
    const commit = {
      sha: "1a2b3c4",
      shortSha: "1a2b3c4",
      subject: "s",
      timestamp: 0,
      added: 0,
      removed: 0,
      pushed: false,
      merge: false,
    };
    expect(sessionCommitsResponseSchema.parse({ commits: [commit] })).toEqual({
      commits: [commit],
    });
    const { pushed: _pushed, ...withoutPushed } = commit;
    const { merge: _merge, ...withoutMerge } = commit;
    for (const incomplete of [withoutPushed, withoutMerge]) {
      expect(() =>
        sessionCommitsResponseSchema.parse({ commits: [incomplete] }),
      ).toThrow();
    }
  });

  it("keeps a link whose fields a newer server added", () => {
    const parsed = sessionLinksResponseSchema.parse({
      links: [
        {
          url: "https://example.com/",
          tab: "conversation",
          kind: "other",
          source: "assistant",
          favicon: "data:",
        },
      ],
    });
    expect(parsed.links).toHaveLength(1);
  });

  it("parses a GitHub link's title and state once the server has them", () => {
    const github = {
      owner: "o",
      repo: "r",
      number: 7,
      title: "Add links",
      state: "merged",
    };
    const body = {
      links: [
        {
          url: "https://github.com/o/r/pull/7",
          tab: "conversation",
          kind: "pr",
          source: "user",
          github,
        },
      ],
    };
    expect(sessionLinksResponseSchema.parse(body)).toEqual(body);
  });

  it("parses another site's page title and favicon origin once the server has them", () => {
    const body = {
      links: [
        {
          url: "https://www.rust-lang.org/learn",
          tab: "conversation",
          kind: "other",
          source: "assistant",
          pageTitle: "Learn Rust",
          faviconOrigin: "https://www.rust-lang.org",
        },
      ],
    };
    expect(sessionLinksResponseSchema.parse(body)).toEqual(body);
  });

  it("drops a GitHub state the wire does not define but keeps the link", () => {
    const parsed = sessionLinksResponseSchema.parse({
      links: [
        {
          url: "https://github.com/o/r/pull/7",
          tab: "conversation",
          kind: "pr",
          source: "user",
          github: { owner: "o", repo: "r", number: 7, state: "draft" },
        },
      ],
    });
    expect(parsed.links[0]?.github).toEqual({
      owner: "o",
      repo: "r",
      number: 7,
    });
  });

  it("rejects a tab or kind the wire does not define", () => {
    const link = {
      url: "https://example.com/",
      tab: "conversation",
      kind: "other",
      source: "user",
    };
    expect(
      sessionLinksResponseSchema.safeParse({
        links: [{ ...link, tab: "aiReferenced" }],
      }).success,
    ).toBe(false);
    expect(
      sessionLinksResponseSchema.safeParse({
        links: [{ ...link, kind: "pull_request" }],
      }).success,
    ).toBe(false);
  });

  it("parses the stats body the server sends", () => {
    const body = {
      events: [
        { at: 1, kind: "prompt", text: "fix it" },
        {
          at: 2,
          kind: "command",
          text: "curl https://a.example/",
          tool: "Bash",
          target: "curl",
          domains: ["a.example"],
          via: ["curl"],
          outcome: "denied",
          deniedBy: "classifier",
          durationMs: 1500,
        },
        {
          at: 3,
          kind: "command",
          text: "sleep 99",
          fullText: "sleep 99 &&\n  echo done",
          tool: "Bash",
          target: "sleep",
          outcome: "interrupted",
        },
        {
          at: 4,
          kind: "compaction",
          text: "auto",
          preTokens: 162000,
          postTokens: 31000,
        },
        {
          at: 5,
          kind: "thinking",
          text: "Check src/auth.ts first.",
          fullText: "Check src/auth.ts first.\nThen run the tests.",
        },
        {
          at: 6,
          kind: "subagent",
          text: "Explore acme-api",
          tool: "Agent",
          outcome: "ok",
          durationMs: 9000,
          agentId: "a1b2c3",
        },
      ],
    };
    expect(sessionStatsResponseSchema.parse(body)).toEqual(body);
  });

  it("keeps an event whose fields or values a newer server added", () => {
    const parsed = sessionStatsResponseSchema.parse({
      events: [
        {
          at: 1,
          kind: "teleport",
          text: "x",
          outcome: "skipped",
          deniedBy: "admin",
          extra: true,
        },
      ],
    });
    expect(parsed.events).toHaveLength(1);
    expect(parsed.events[0]?.kind).toBe("tool");
    expect(parsed.events[0]?.outcome).toBeUndefined();
    expect(parsed.events[0]?.deniedBy).toBeUndefined();
  });
});

describe("sessionSearchResponseSchema", () => {
  it("parses the server's wire shape", () => {
    const body = {
      terminals: [
        {
          cockpitTerminalId: "t1",
          hits: [
            {
              position: 4,
              event: {
                at: 2,
                kind: "command",
                text: "make deploy",
                tool: "Bash",
                target: "make",
                outcome: "ok",
              },
            },
            { position: 0, event: { at: 1, kind: "prompt", text: "deploy" } },
          ],
        },
      ],
    };
    expect(sessionSearchResponseSchema.parse(body)).toEqual(body);
  });
});

describe("cockpitTerminalHistoryResponseSchema", () => {
  it("parses the server's wire shape, with optional facts left out", () => {
    const body = {
      items: [
        { kind: "prompt", text: "hi", images: 1, at: 1 },
        { kind: "assistant_text", text: "hello", at: 2 },
        { kind: "tool_use", text: "ls", tool: "Bash", at: 3 },
        { kind: "tool_result", text: "a.txt", at: 4 },
        { kind: "compact", text: "" },
      ],
      nextBefore: 10,
    };
    expect(cockpitTerminalHistoryResponseSchema.parse(body)).toEqual(body);
  });

  it("keeps an item of a kind a newer server added, and a last page", () => {
    const parsed = cockpitTerminalHistoryResponseSchema.parse({
      items: [{ kind: "teleport", text: "x" }],
      nextBefore: null,
    });
    expect(parsed.items[0]?.kind).toBe("tool_result");
    expect(parsed.nextBefore).toBeNull();
  });
});

describe("backgroundTasksResponseSchema", () => {
  it("parses the server's wire shape, with optional facts left out", () => {
    const body = {
      tasks: [
        {
          cockpitTerminalId: "t1",
          org: "org",
          repo: "repo",
          cwd: "/w/repo",
          sid: "s1",
          taskId: "b1",
          kind: "shell",
          description: "Run CI",
          command: "make ci",
          startedAt: 1_795_074_693_778,
          phase: "running",
          outputModifiedAt: 1_795_074_700_000,
          lastLine: "waiting",
          lastLineRepeats: 3,
        },
        {
          cockpitTerminalId: "t1",
          org: "org",
          repo: "repo",
          cwd: "/w/repo",
          sid: "s1",
          taskId: "b2",
          kind: "mcp",
          description: "",
          command: "browser/evaluate",
          phase: "ended",
          endStatus: "failed",
          exitCode: 3,
          endedAt: 1_795_074_720_000,
          lastLineRepeats: 0,
        },
      ],
    };
    expect(backgroundTasksResponseSchema.parse(body)).toEqual(body);
  });

  it("reads a task from an older server, which sends no kind, as a shell", () => {
    const parsed = backgroundTasksResponseSchema.parse({
      tasks: [
        {
          cockpitTerminalId: "t1",
          org: "org",
          repo: "repo",
          cwd: "/w/repo",
          sid: "s1",
          taskId: "b1",
          description: "",
          command: "make ci",
          phase: "running",
          lastLineRepeats: 0,
        },
      ],
    });
    expect(parsed.tasks[0]?.kind).toBe("shell");
  });

  it("rejects an unknown phase", () => {
    expect(() => backgroundTaskPhaseSchema.parse("paused")).toThrow();
  });
});

describe("log.report", () => {
  const open = {
    kind: "operation",
    op: "terminal.open",
    opId: "op-1",
    cockpitTerminalId: "@1",
    totalMs: 1800,
    outcome: "shown",
    cause: "switch",
    keptLive: false,
    replayChars: 2_700_000,
    sizeChanges: 12,
    pullBacks: 3,
    rows: 9000,
    firstByteMs: 4,
    parseMs: 200,
    resizeMs: 50,
    blockedMs: 900,
    settleMs: 150,
    drawMs: 30,
  };
  const accepts = (entry: unknown) =>
    clientMessageSchema.safeParse({
      t: "log.report",
      records: [{ agoMs: 0, entry }],
      dropped: 0,
    }).success;

  it("takes an operation with ids, numbers and fixed words", () => {
    expect(accepts(open)).toBe(true);
  });

  it("takes output that did not arrive or was not written", () => {
    expect(
      accepts({
        kind: "output_not_received",
        cockpitTerminalId: "@1",
        after: "switch",
        waitedMs: 10_000,
      }),
    ).toBe(true);
    expect(
      accepts({
        kind: "output_not_written",
        cockpitTerminalId: "@1",
        waitedMs: 10_000,
        unwrittenChars: 20_000,
        queuedSteps: 3,
        xtermWrites: 1,
        xtermUnparsed: 0,
        replaying: true,
      }),
    ).toBe(true);
    expect(
      accepts({
        kind: "output_not_received",
        cockpitTerminalId: "@1",
        after: "some text",
        waitedMs: 1,
      }),
    ).toBe(false);
  });

  const start = {
    kind: "operation",
    op: "terminal.start",
    opId: "op-2",
    cockpitTerminalId: "@2",
    totalMs: 1700,
    outcome: "ready",
    cause: "new",
    listedMs: 40,
    shellMs: 40,
    claudeMs: 600,
    connectMs: 1200,
    readyMs: 1700,
    blockedMs: 300,
  };
  const input = {
    kind: "operation",
    op: "terminal.input",
    opId: "op-3",
    cockpitTerminalId: "@1",
    totalMs: 4000,
    outcome: "ended",
    keys: 12,
    measured: 5,
    arriveP50Ms: 30,
    arriveP90Ms: 80,
    arriveMaxMs: 90,
    echoP50Ms: 35,
    echoP90Ms: 90,
    echoMaxMs: 120,
    blockedMs: 50,
  };

  it("takes the start of a new terminal, before it is listed too", () => {
    expect(accepts(start)).toBe(true);
    const { cockpitTerminalId: _, listedMs: __, ...unlisted } = start;
    expect(accepts({ ...unlisted, outcome: "timeout" })).toBe(true);
  });

  it("takes a run of typing, with no key measured too", () => {
    expect(accepts(input)).toBe(true);
    const {
      arriveP50Ms: _a,
      arriveP90Ms: _b,
      arriveMaxMs: _c,
      echoP50Ms: _d,
      echoP90Ms: _e,
      echoMaxMs: _f,
      ...unmeasured
    } = input;
    expect(accepts({ ...unmeasured, measured: 0 })).toBe(true);
  });

  it.each([
    ["a start with a free-text outcome", { ...start, outcome: "slow" }],
    ["a start with a field of an opening", { ...start, replayChars: 1 }],
    ["typing with the text typed", { ...input, data: "ls" }],
    ["an unknown operation", { ...input, op: "terminal.other" }],
  ])("refuses %s", (_, entry) => {
    expect(accepts(entry)).toBe(false);
  });

  it.each([
    ["an unknown field", { ...open, title: "x" }],
    ["free text as a fixed word", { ...open, outcome: "some text" }],
    ["free text as an id", { ...open, opId: "some text" }],
    ["a path as an id", { ...open, cockpitTerminalId: "/Users/alice/api" }],
    ["text as a number", { ...open, rows: "many" }],
    ["an unknown kind", { kind: "other" }],
  ])("refuses %s", (_, entry) => {
    expect(accepts(entry)).toBe(false);
  });
});
