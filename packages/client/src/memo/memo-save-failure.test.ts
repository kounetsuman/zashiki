import { MEMO_MAX_CHARS } from "@zashiki/shared";
import { describe, expect, it } from "vitest";

import { memoSaveFailureNotice } from "./memo-save-failure.js";
import { MemoTooLongError } from "./memo-saver.js";

const t = (key: string, opts?: Record<string, unknown>): string =>
  opts ? `${key} ${JSON.stringify(opts)}` : key;

describe("memoSaveFailureNotice", () => {
  it("says the Memo is too long, how long it is, and how much to cut", () => {
    const notice = memoSaveFailureNotice(
      new MemoTooLongError(MEMO_MAX_CHARS + 1234),
      t,
      "save",
    );

    expect(notice).toEqual({
      level: "error",
      title: "memoSaveError.title",
      body: t("memoSaveError.tooLong", {
        length: (MEMO_MAX_CHARS + 1234).toLocaleString(),
        limit: MEMO_MAX_CHARS.toLocaleString(),
        over: (1234).toLocaleString(),
      }),
    });
  });

  it("keeps the connection advice for any other failure", () => {
    const notice = memoSaveFailureNotice(new Error("network"), t, "save");

    expect(notice.body).toBe("memoSaveError.connection");
  });

  it("says the update was canceled when the save came before an update", () => {
    const notice = memoSaveFailureNotice(
      new MemoTooLongError(MEMO_MAX_CHARS + 1),
      t,
      "update",
    );

    expect(notice.title).toBe("memoSaveError.updateCanceled");
  });
});
