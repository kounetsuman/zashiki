import { MemoTooLongError } from "./memo-saver.js";

/** Long enough to read the counts in the too-long message; the default toast is gone in under 2s. */
export const MEMO_TOO_LONG_TOAST_MS = 8000;

type Translate = (key: string, opts?: Record<string, unknown>) => string;

export interface MemoSaveFailureToast {
  message: string;
  durationMs?: number;
}

export function memoTooLongToast(
  error: MemoTooLongError,
  t: Translate,
  key: "toast.memoTooLong" | "update.memoTooLong" = "toast.memoTooLong",
): MemoSaveFailureToast {
  return {
    message: t(key, {
      length: error.length.toLocaleString(),
      limit: error.limit.toLocaleString(),
      over: (error.length - error.limit).toLocaleString(),
    }),
    durationMs: MEMO_TOO_LONG_TOAST_MS,
  };
}

export function memoSaveFailureToast(
  error: unknown,
  t: Translate,
): MemoSaveFailureToast {
  if (error instanceof MemoTooLongError) return memoTooLongToast(error, t);
  return { message: t("toast.memoSaveFailed") };
}
