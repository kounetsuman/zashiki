import { describe, expect, it } from "vitest";

import {
  DEFAULT_CONFIG,
  DEFAULT_DASHBOARD_SETTINGS,
  DEFAULT_FILE_SIZE_LIMITS,
  DEFAULT_FOOTER_THRESHOLDS,
  DEFAULT_LIVE_TERMINAL_MEMORY_PERCENT,
  DEFAULT_MAX_VISIBLE_TOASTS,
  DEFAULT_NOTIFICATION_SETTINGS,
  DEFAULT_STARTUP_CONFIG,
  dashboardSettingsSchema,
  fileSizeLimitsSchema,
  footerThresholdsSchema,
  liveTerminalMemoryPercentSchema,
  logFileMaxMbSchema,
  notificationSettingsSchema,
  parseConfig,
  parseStartupConfig,
} from "./config.js";

describe("parseConfig", () => {
  it("falls back to defaults for empty/unspecified input", () => {
    expect(parseConfig(undefined)).toEqual(DEFAULT_CONFIG);
    expect(parseConfig(null)).toEqual(DEFAULT_CONFIG);
    expect(parseConfig({})).toEqual(DEFAULT_CONFIG);
  });

  it("reads updateCheck as an opt-out (default on)", () => {
    expect(parseConfig({ updateCheck: false })).toEqual({
      ...DEFAULT_CONFIG,
      updateCheck: false,
    });
  });

  it("reads the notifications block, filling absent categories with defaults", () => {
    const parsed = parseConfig({
      notifications: {
        enabled: true,
        categories: { subagentStart: { notify: true, sound: false } },
      },
    });
    expect(parsed.notifications.enabled).toBe(true);
    expect(parsed.notifications.categories.subagentStart).toEqual({
      notify: true,
      sound: false,
      soundType:
        DEFAULT_NOTIFICATION_SETTINGS.categories.subagentStart.soundType,
    });
    expect(parsed.notifications.categories.waiting).toEqual(
      DEFAULT_NOTIFICATION_SETTINGS.categories.waiting,
    );
  });

  it("falls back to defaults for fields with an invalid type (does not throw)", () => {
    expect(parseConfig({ notifySound: "yes", updateCheck: 1 })).toEqual(
      DEFAULT_CONFIG,
    );
  });

  it("returns defaults without throwing for non-object input", () => {
    expect(parseConfig(42)).toEqual(DEFAULT_CONFIG);
    expect(parseConfig("nope")).toEqual(DEFAULT_CONFIG);
    expect(parseConfig([])).toEqual(DEFAULT_CONFIG);
  });

  it("ignores unknown fields", () => {
    expect(parseConfig({ updateCheck: false, extra: "x" })).toEqual({
      ...DEFAULT_CONFIG,
      updateCheck: false,
    });
  });

  describe("legacy notifySound migration", () => {
    it("maps a legacy notifySound=false to the master being off", () => {
      const parsed = parseConfig({ notifySound: false });
      expect(parsed.notifications.enabled).toBe(false);
      expect(parsed.notifications.categories).toEqual(
        DEFAULT_NOTIFICATION_SETTINGS.categories,
      );
    });

    it("leaves the master on when legacy notifySound is true or absent", () => {
      expect(parseConfig({ notifySound: true }).notifications.enabled).toBe(
        true,
      );
      expect(parseConfig({}).notifications.enabled).toBe(true);
    });

    it("lets an explicit notifications block win over the legacy field", () => {
      const parsed = parseConfig({
        notifySound: false,
        notifications: { enabled: true },
      });
      expect(parsed.notifications.enabled).toBe(true);
    });
  });
});

describe("dashboardSettingsSchema", () => {
  const parse = (input: unknown) => dashboardSettingsSchema.parse(input);

  it("is off, with the standard moment and frequency, for empty/absent input", () => {
    expect(parse(undefined)).toEqual(DEFAULT_DASHBOARD_SETTINGS);
    expect(parse({})).toEqual(DEFAULT_DASHBOARD_SETTINGS);
  });

  it("round-trips a configured page", () => {
    const configured = {
      url: "file:///Users/me/board.html",
      showOn: "both",
      frequency: "once_per_day",
    };
    expect(parse(configured)).toEqual(configured);
  });

  it("keeps the url when another field is hand-edited to an unknown value", () => {
    expect(parse({ url: "https://dash.example", showOn: "someday" })).toEqual({
      ...DEFAULT_DASHBOARD_SETTINGS,
      url: "https://dash.example",
    });
    expect(parse({ url: "https://dash.example", frequency: "hourly" })).toEqual(
      {
        ...DEFAULT_DASHBOARD_SETTINGS,
        url: "https://dash.example",
      },
    );
  });

  it("returns defaults for non-object input without throwing", () => {
    expect(parse("nope")).toEqual(DEFAULT_DASHBOARD_SETTINGS);
    expect(parse(null)).toEqual(DEFAULT_DASHBOARD_SETTINGS);
  });
});

describe("fileSizeLimitsSchema", () => {
  const MIB = 1024 * 1024;
  const parse = (input: unknown) => fileSizeLimitsSchema.parse(input);

  it("is 20 MiB / 200 MiB for empty/absent input", () => {
    expect(DEFAULT_FILE_SIZE_LIMITS).toEqual({
      confirmBytes: 20 * MIB,
      maxBytes: 200 * MIB,
    });
    expect(parse(undefined)).toEqual(DEFAULT_FILE_SIZE_LIMITS);
    expect(parse({})).toEqual(DEFAULT_FILE_SIZE_LIMITS);
    expect(parse("nope")).toEqual(DEFAULT_FILE_SIZE_LIMITS);
  });

  it("keeps whole sizes from 1 MiB up to 1 GiB, with the confirm size at most the maximum", () => {
    for (const limits of [
      { confirmBytes: 5 * MIB, maxBytes: 50 * MIB },
      { confirmBytes: MIB, maxBytes: 1024 * MIB },
      { confirmBytes: 30 * MIB, maxBytes: 30 * MIB },
    ]) {
      expect(parse(limits)).toEqual(limits);
    }
  });

  it("falls back per size when one is out of range or not a whole number", () => {
    for (const maxBytes of [
      MIB - 1,
      1024 * MIB + 1,
      5 * MIB + 0.5,
      -1,
      "big",
    ]) {
      expect(parse({ confirmBytes: 5 * MIB, maxBytes }).maxBytes).toBe(
        200 * MIB,
      );
    }
    for (const confirmBytes of [MIB - 1, 100 * MIB, 5 * MIB + 0.5, null]) {
      expect(parse({ confirmBytes, maxBytes: 50 * MIB })).toEqual({
        confirmBytes: 20 * MIB,
        maxBytes: 50 * MIB,
      });
    }
    expect(parse({ maxBytes: 10 * MIB })).toEqual({
      confirmBytes: 10 * MIB,
      maxBytes: 10 * MIB,
    });
  });
});

describe("notificationSettingsSchema", () => {
  const parse = (input: unknown) => notificationSettingsSchema.parse(input);

  it("fills every category with its default for empty/absent input", () => {
    expect(parse(undefined)).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
    expect(parse({})).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
  });

  it("degrades a malformed category back to its default without throwing", () => {
    const result = parse({
      categories: { done: { notify: "yes", sound: 1 } },
    });
    expect(result.categories.done).toEqual(
      DEFAULT_NOTIFICATION_SETTINGS.categories.done,
    );
  });

  it("round-trips a chosen soundType", () => {
    const result = parse({
      categories: { waiting: { notify: true, sound: true, soundType: "bell" } },
    });
    expect(result.categories.waiting.soundType).toBe("bell");
  });

  it("falls back to the category default for an unknown soundType", () => {
    const result = parse({
      categories: { done: { notify: true, sound: true, soundType: "nope" } },
    });
    expect(result.categories.done.soundType).toBe(
      DEFAULT_NOTIFICATION_SETTINGS.categories.done.soundType,
    );
  });

  describe("maxVisibleToasts", () => {
    const maxVisibleToasts = (value: unknown) =>
      parse({ maxVisibleToasts: value }).maxVisibleToasts;

    it("is 3 when absent (configs saved before the setting existed)", () => {
      expect(DEFAULT_MAX_VISIBLE_TOASTS).toBe(3);
      expect(parse({ enabled: true }).maxVisibleToasts).toBe(3);
      expect(parse(undefined).maxVisibleToasts).toBe(3);
    });

    it("keeps whole numbers from 3 to 10", () => {
      expect(maxVisibleToasts(3)).toBe(3);
      expect(maxVisibleToasts(7)).toBe(7);
      expect(maxVisibleToasts(10)).toBe(10);
    });

    it("clamps whole numbers outside 3 to 10 into that range", () => {
      expect(maxVisibleToasts(2)).toBe(3);
      expect(maxVisibleToasts(0)).toBe(3);
      expect(maxVisibleToasts(-5)).toBe(3);
      expect(maxVisibleToasts(11)).toBe(10);
      expect(maxVisibleToasts(1000)).toBe(10);
    });

    it("falls back to 3 for malformed values, keeping the other settings", () => {
      for (const value of [null, "5", 4.5, Number.NaN, true, {}]) {
        const result = parse({ enabled: false, maxVisibleToasts: value });
        expect(result.maxVisibleToasts).toBe(3);
        expect(result.enabled).toBe(false);
      }
    });
  });
});

describe("parseStartupConfig", () => {
  it("empty input yields defaults (notifyMode unspecified)", () => {
    expect(parseStartupConfig(undefined)).toEqual(DEFAULT_STARTUP_CONFIG);
    expect(parseStartupConfig({})).toEqual(DEFAULT_STARTUP_CONFIG);
  });

  it("reads notifyMode", () => {
    expect(parseStartupConfig({ notifyMode: "both" })).toEqual({
      notifyMode: "both",
    });
  });

  it("falls back to the default (unspecified) for an invalid notifyMode without throwing", () => {
    expect(parseStartupConfig({ notifyMode: "wat" })).toEqual(
      DEFAULT_STARTUP_CONFIG,
    );
    expect(parseStartupConfig(123)).toEqual(DEFAULT_STARTUP_CONFIG);
  });
});

describe("footerThresholdsSchema", () => {
  const parse = (input: unknown) => footerThresholdsSchema.parse(input);

  it("fills every band with the current defaults for empty/absent input", () => {
    expect(parse(undefined)).toEqual(DEFAULT_FOOTER_THRESHOLDS);
    expect(parse({})).toEqual(DEFAULT_FOOTER_THRESHOLDS);
  });

  it("merges a partial config per field without dropping the others to zero", () => {
    const result = parse({
      usagePercent: { warn: { enabled: false, value: 40 } },
    });
    expect(result.usagePercent.warn).toEqual({ enabled: false, value: 40 });
    expect(result.usagePercent.high).toEqual(
      DEFAULT_FOOTER_THRESHOLDS.usagePercent.high,
    );
    expect(result.sessionTokens).toEqual(
      DEFAULT_FOOTER_THRESHOLDS.sessionTokens,
    );
    expect(result.elapsedMs).toEqual(DEFAULT_FOOTER_THRESHOLDS.elapsedMs);
  });

  it("degrades a non-integer value to the default, matching the server's integer contract", () => {
    expect(
      parse({ usagePercent: { warn: { enabled: true, value: 50.7 } } })
        .usagePercent.warn,
    ).toEqual(DEFAULT_FOOTER_THRESHOLDS.usagePercent.warn);
  });

  it("rejects malformed values field-by-field back to the default", () => {
    expect(
      parse({ usagePercent: { crit: { enabled: "yes", value: -5 } } })
        .usagePercent.crit,
    ).toEqual(DEFAULT_FOOTER_THRESHOLDS.usagePercent.crit);
    expect(
      parse({ elapsedMs: { crit: { value: "soon" } } }).elapsedMs.crit,
    ).toEqual(DEFAULT_FOOTER_THRESHOLDS.elapsedMs.crit);
  });

  it("returns defaults for non-object input without throwing", () => {
    expect(parse(42)).toEqual(DEFAULT_FOOTER_THRESHOLDS);
    expect(parse("nope")).toEqual(DEFAULT_FOOTER_THRESHOLDS);
  });
});

describe("logFileMaxMbSchema", () => {
  const parse = (input: unknown) => logFileMaxMbSchema.parse(input);

  it("is 10 for absent or malformed input", () => {
    for (const input of [undefined, null, "20", 7.5, {}]) {
      expect(parse(input)).toBe(10);
    }
  });

  it("keeps whole numbers from 1 to 100 and clamps the rest into that range", () => {
    expect([0, 1, 20, 100, 101].map(parse)).toEqual([1, 1, 20, 100, 100]);
  });
});

describe("liveTerminalMemoryPercentSchema", () => {
  const parse = (input: unknown) =>
    liveTerminalMemoryPercentSchema.parse(input);

  it("is 5 for absent or malformed input", () => {
    expect(DEFAULT_LIVE_TERMINAL_MEMORY_PERCENT).toBe(5);
    for (const input of [undefined, null, "10", 7.5, Number.NaN, {}]) {
      expect(parse(input)).toBe(5);
    }
  });

  it("keeps whole percents from 1 to 50 and clamps the rest into that range", () => {
    expect(parse(1)).toBe(1);
    expect(parse(12)).toBe(12);
    expect(parse(50)).toBe(50);
    expect(parse(0)).toBe(1);
    expect(parse(-3)).toBe(1);
    expect(parse(51)).toBe(50);
    expect(parse(1000)).toBe(50);
  });
});

describe("defaults filled in by the schemas", () => {
  it("are fresh copies, so mutating a parsed value never changes the exported defaults", () => {
    const notifications = notificationSettingsSchema.parse(undefined);
    const nested = notificationSettingsSchema.parse({});
    const dashboard = dashboardSettingsSchema.parse(undefined);
    const fileSizeLimits = fileSizeLimitsSchema.parse(undefined);
    const footer = footerThresholdsSchema.parse(undefined);
    const nestedFooter = footerThresholdsSchema.parse({});

    expect(notifications).not.toBe(DEFAULT_NOTIFICATION_SETTINGS);
    expect(notifications.categories).not.toBe(
      DEFAULT_NOTIFICATION_SETTINGS.categories,
    );
    expect(nested.categories).not.toBe(
      DEFAULT_NOTIFICATION_SETTINGS.categories,
    );
    expect(nested.categories.waiting).not.toBe(
      DEFAULT_NOTIFICATION_SETTINGS.categories.waiting,
    );
    expect(dashboard).not.toBe(DEFAULT_DASHBOARD_SETTINGS);
    expect(fileSizeLimits).not.toBe(DEFAULT_FILE_SIZE_LIMITS);
    expect(footer).not.toBe(DEFAULT_FOOTER_THRESHOLDS);
    expect(footer.usagePercent).not.toBe(
      DEFAULT_FOOTER_THRESHOLDS.usagePercent,
    );
    expect(nestedFooter.usagePercent).not.toBe(
      DEFAULT_FOOTER_THRESHOLDS.usagePercent,
    );
    expect(
      footerThresholdsSchema.parse({ usagePercent: {} }).usagePercent.warn,
    ).not.toBe(DEFAULT_FOOTER_THRESHOLDS.usagePercent.warn);
  });

  it("are fresh copies when a malformed value falls back to its default", () => {
    expect(notificationSettingsSchema.parse("bad")).not.toBe(
      DEFAULT_NOTIFICATION_SETTINGS,
    );
    expect(dashboardSettingsSchema.parse("bad")).not.toBe(
      DEFAULT_DASHBOARD_SETTINGS,
    );
    expect(fileSizeLimitsSchema.parse("bad")).not.toBe(
      DEFAULT_FILE_SIZE_LIMITS,
    );
    expect(footerThresholdsSchema.parse("bad")).not.toBe(
      DEFAULT_FOOTER_THRESHOLDS,
    );
  });
});

describe("parseConfig on a malformed file", () => {
  it("returns its own copy of the defaults", () => {
    const parsed = parseConfig("bad");
    expect(parsed.notifications).not.toBe(DEFAULT_NOTIFICATION_SETTINGS);
    expect(parsed.notifications.categories).not.toBe(
      DEFAULT_NOTIFICATION_SETTINGS.categories,
    );
    expect(parsed.dashboard).not.toBe(DEFAULT_DASHBOARD_SETTINGS);
  });
});
