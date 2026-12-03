import type { LocalNotice } from "../state/local-notices.js";
import { MemoTooLongError } from "./memo-saver.js";

type Translate = (key: string, opts?: Record<string, unknown>) => string;

/** What to tell the user when a Memo save fails, either on its own or as the step before an update. */
export function memoSaveFailureNotice(
  error: unknown,
  t: Translate,
  during: "save" | "update",
): LocalNotice {
  return {
    level: "error",
    title: t(
      during === "update"
        ? "memoSaveError.updateCanceled"
        : "memoSaveError.title",
    ),
    body:
      error instanceof MemoTooLongError
        ? t("memoSaveError.tooLong", {
            length: error.length.toLocaleString(),
            limit: error.limit.toLocaleString(),
            over: (error.length - error.limit).toLocaleString(),
          })
        : t("memoSaveError.connection"),
  };
}
