import { describe, expect, it } from "vitest";

import { replaceLocalNotice } from "./local-notices.js";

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
        sticky: false,
        dismissible: true,
      },
    ]);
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
