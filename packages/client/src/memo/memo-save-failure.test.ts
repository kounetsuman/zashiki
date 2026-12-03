import { MEMO_MAX_CHARS } from "@zashiki/shared";
import { describe, expect, it } from "vitest";

import { memoSaveFailureToast } from "./memo-save-failure.js";
import { MemoTooLongError } from "./memo-saver.js";

describe("memoSaveFailureToast", () => {
  it("says the Memo is too long, how long it is, and how much to cut", () => {
    const toast = memoSaveFailureToast(
      new MemoTooLongError(MEMO_MAX_CHARS + 1234),
    );

    expect(toast).toEqual({
      key: "toast.memoTooLong",
      values: {
        length: (MEMO_MAX_CHARS + 1234).toLocaleString(),
        limit: MEMO_MAX_CHARS.toLocaleString(),
        over: (1234).toLocaleString(),
      },
    });
  });

  it("keeps the connection message for any other failure", () => {
    expect(memoSaveFailureToast(new Error("network"))).toEqual({
      key: "toast.memoSaveFailed",
    });
  });
});
