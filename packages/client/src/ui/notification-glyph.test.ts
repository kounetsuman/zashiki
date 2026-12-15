import type { Notification } from "@zashiki/shared";
import { describe, expect, it } from "vitest";
import {
  notificationGlyph,
  notificationTitleText,
  notifyKindGlyph,
} from "./notification-glyph.js";

function note(over: Partial<Notification> = {}): Notification {
  return {
    id: "n1",
    level: "info",
    title: "title",
    body: null,
    createdAt: 1,
    sticky: false,
    dismissible: true,
    ...over,
  };
}

describe("notifyKindGlyph", () => {
  it("waiting needs the user; every other session event is normal", () => {
    expect(notifyKindGlyph("waiting")).toEqual({
      icon: "hourglass_empty",
      tone: "attention",
    });
    expect(notifyKindGlyph("done")).toEqual({
      icon: "check_circle",
      tone: "normal",
    });
    expect(notifyKindGlyph("subagent_start")).toEqual({
      icon: "smart_toy",
      tone: "normal",
    });
    expect(notifyKindGlyph("subagent_end")).toEqual({
      icon: "smart_toy",
      tone: "normal",
    });
    expect(notifyKindGlyph("shell_start")).toEqual({
      icon: "terminal",
      tone: "normal",
    });
    expect(notifyKindGlyph("shell_end")).toEqual({
      icon: "terminal",
      tone: "normal",
    });
  });
});

describe("notificationGlyph", () => {
  it("follows the session event when the entry has one", () => {
    expect(notificationGlyph(note({ notifyKind: "waiting" }))).toEqual(
      notifyKindGlyph("waiting"),
    );
  });

  it("reads the event from the leading emoji of an entry saved without a kind", () => {
    expect(notificationGlyph(note({ title: "⏳ 応答待ち repo" })).tone).toBe(
      "attention",
    );
    expect(notificationGlyph(note({ title: "✅ 完了 repo" })).icon).toBe(
      "check_circle",
    );
    expect(
      notificationGlyph(note({ title: "🤖 サブエージェント終了 repo" })).icon,
    ).toBe("smart_toy");
    expect(
      notificationGlyph(note({ title: "🐚 バックグラウンドシェル開始 repo" }))
        .icon,
    ).toBe("terminal");
  });

  it("falls back to the level for system notices", () => {
    expect(notificationGlyph(note({ level: "info" }))).toEqual({
      icon: "info",
      tone: "normal",
    });
    expect(notificationGlyph(note({ level: "warn" }))).toEqual({
      icon: "warning",
      tone: "attention",
    });
    expect(notificationGlyph(note({ level: "error" }))).toEqual({
      icon: "error",
      tone: "failure",
    });
  });
});

describe("notificationTitleText", () => {
  it.each([
    ["⚠️ エディタを起動できません", "エディタを起動できません"],
    [
      "🆕 新しいバージョン 1.2.3 が利用できます",
      "新しいバージョン 1.2.3 が利用できます",
    ],
    ["✅ 完了 repo-a", "完了 repo-a"],
    ["internal", "internal"],
    ["PTY 🙂 inside", "PTY 🙂 inside"],
    ["👍🏽 ok", "ok"],
    ["© 2026 notice", "© 2026 notice"],
    ["⚠️", "⚠️"],
  ])("drops the leading emoji from %j", (title, expected) => {
    expect(notificationTitleText(title)).toBe(expected);
  });
});
