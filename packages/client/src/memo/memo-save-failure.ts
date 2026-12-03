import { MemoTooLongError } from "./memo-saver.js";

export type MemoSaveFailureToast =
  | { key: "toast.memoSaveFailed" }
  | {
      key: "toast.memoTooLong";
      values: { length: string; limit: string; over: string };
    };

export function memoSaveFailureToast(error: unknown): MemoSaveFailureToast {
  if (!(error instanceof MemoTooLongError))
    return { key: "toast.memoSaveFailed" };
  return {
    key: "toast.memoTooLong",
    values: {
      length: error.length.toLocaleString(),
      limit: error.limit.toLocaleString(),
      over: (error.length - error.limit).toLocaleString(),
    },
  };
}
