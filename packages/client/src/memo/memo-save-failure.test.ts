import { MEMO_MAX_CHARS } from "@zashiki/shared";
import { describe, expect, it } from "vitest";

import {
  MEMO_TOO_LONG_TOAST_MS,
  memoSaveFailureToast,
} from "./memo-save-failure.js";
import { MemoTooLongError } from "./memo-saver.js";

const t = (key: string, opts?: Record<string, unknown>): string =>
  opts ? `${key} ${JSON.stringify(opts)}` : key;

describe("memoSaveFailureToast", () => {
  it("says the Memo is too long, how long it is, and how much to cut", () => {
    const toast = memoSaveFailureToast(
      new MemoTooLongError(MEMO_MAX_CHARS + 1234),
      t,
    );

    expect(toast.message).toBe(
      t("toast.memoTooLong", {
        length: (MEMO_MAX_CHARS + 1234).toLocaleString(),
        limit: MEMO_MAX_CHARS.toLocaleString(),
        over: (1234).toLocaleString(),
      }),
    );
  });

  it("stays up long enough to read the counts", () => {
    const toast = memoSaveFailureToast(
      new MemoTooLongError(MEMO_MAX_CHARS + 1),
      t,
    );

    expect(toast.durationMs).toBe(MEMO_TOO_LONG_TOAST_MS);
  });

  it("keeps the connection message for any other failure", () => {
    expect(memoSaveFailureToast(new Error("network"), t)).toEqual({
      message: "toast.memoSaveFailed",
    });
  });
});
