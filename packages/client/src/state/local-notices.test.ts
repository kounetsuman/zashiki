import { describe, expect, it } from "vitest";

import { clearLocalNotice, replaceLocalNotice } from "./local-notices.js";

const notice = { level: "error" as const, title: "t", body: "b" };

describe("replaceLocalNotice", () => {
  it("adds a toast-only notification", () => {
    const next = replaceLocalNotice([], "memo-save", notice, 1, 100);

    expect(next).toEqual([
      {
        id: "local:memo-save:1",
        level: "error",
        title: "t",
        body: "b",
        createdAt: 100,
        sticky: true,
        dismissible: true,
      },
    ]);
  });

  it("lets a warning auto-hide while an error stays until closed", () => {
    const next = replaceLocalNotice(
      [],
      "file-too-large",
      { ...notice, level: "warn" },
      1,
      100,
    );

    expect(next[0]?.sticky).toBe(false);
  });

  it("lets an error that asks to auto-hide go away on its own", () => {
    const next = replaceLocalNotice(
      [],
      "file-too-large",
      { ...notice, sticky: false },
      1,
      100,
    );

    expect(next[0]?.sticky).toBe(false);
  });

  it("replaces the earlier notice with the same key under a new id, so a closed toast shows again", () => {
    const first = replaceLocalNotice([], "memo-save", notice, 1, 100);
    const second = replaceLocalNotice(
      first,
      "memo-save",
      { ...notice, body: "again" },
      2,
      200,
    );

    expect(second.map((n) => [n.id, n.body])).toEqual([
      ["local:memo-save:2", "again"],
    ]);
  });

  it("keeps notices with other keys", () => {
    const first = replaceLocalNotice([], "memo-save", notice, 1, 100);
    const second = replaceLocalNotice(first, "update", notice, 2, 200);

    expect(second.map((n) => n.id)).toEqual([
      "local:memo-save:1",
      "local:update:2",
    ]);
  });
});

describe("clearLocalNotice", () => {
  it("drops only the notice under that key", () => {
    const shown = replaceLocalNotice(
      replaceLocalNotice([], "memo-save", notice, 1, 100),
      "update",
      notice,
      2,
      200,
    );

    expect(clearLocalNotice(shown, "memo-save").map((n) => n.id)).toEqual([
      "local:update:2",
    ]);
  });

  it("returns the same list when nothing is shown under that key", () => {
    const shown = replaceLocalNotice([], "update", notice, 1, 100);

    expect(clearLocalNotice(shown, "memo-save")).toBe(shown);
  });
});
