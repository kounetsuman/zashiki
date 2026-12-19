import { FILE_SIZE_LIMIT_CEILING_BYTES } from "@zashiki/shared";
import type { LocalNotice } from "../state/local-notices.js";

import { formatFileSize } from "../viewer/large-file.js";
import type { FileDropError } from "./useFileDrop.js";

type Translate = (key: string, opts?: Record<string, unknown>) => string;

/** A failure notice and the key it replaces: a repeat of the same kind re-shows, other kinds stay. */
export interface FailureNotice {
  key: string;
  notice: LocalNotice;
}

export type FsOperation = "reveal" | "rename";

/** A rename was refused before reaching the server because the new name is not a single path segment. */
export class InvalidFileNameError extends Error {
  constructor(readonly newName: string) {
    super(`invalid file name: ${newName}`);
  }
}

function fsFailureBody(
  operation: FsOperation,
  error: unknown,
  t: Translate,
): string {
  if (error instanceof InvalidFileNameError) {
    return t("failureNotice.invalidNameAdvice", { newName: error.newName });
  }
  return adviceWithDetail(t(FS_ADVICE[operation]), errorDetail(error), t);
}

function errorDetail(error: unknown): string | null {
  const text = (error instanceof Error ? error.message : String(error)).trim();
  return text === "" ? null : text;
}

function adviceWithDetail(
  advice: string,
  detail: string | null,
  t: Translate,
): string {
  return detail === null
    ? advice
    : `${advice} ${t("failureNotice.detail", { detail })}`;
}

const FS_TITLE: Record<FsOperation, string> = {
  reveal: "failureNotice.revealTitle",
  rename: "failureNotice.renameTitle",
};

const FS_ADVICE: Record<FsOperation, string> = {
  reveal: "failureNotice.revealAdvice",
  rename: "failureNotice.renameAdvice",
};

/** A Finder reveal or rename of `name` failed. */
export function fsFailureNotice(
  operation: FsOperation,
  name: string,
  error: unknown,
  t: Translate,
): FailureNotice {
  return {
    key: `fs-${operation}`,
    notice: {
      level: "error",
      title: t(FS_TITLE[operation], { name }),
      body: fsFailureBody(operation, error, t),
    },
  };
}

/** The diff's "Open in editor" could not hand `name` to the editor. */
export function openInEditorFailureNotice(
  name: string,
  error: unknown,
  t: Translate,
): FailureNotice {
  return {
    key: "git-open",
    notice: {
      level: "error",
      title: t("failureNotice.openInEditorTitle", { name }),
      body: adviceWithDetail(
        t("failureNotice.openInEditorAdvice"),
        errorDetail(error),
        t,
      ),
    },
  };
}

/** A dropped or picked file could not be shown in the viewer. */
export function unreadableFileNotice(
  name: string,
  error: FileDropError,
  maxBytes: number,
  t: Translate,
): FailureNotice {
  const max = formatFileSize(maxBytes);
  return error === "tooLarge"
    ? {
        key: "file-too-large",
        notice: {
          level: "error",
          sticky: false,
          title: t("failureNotice.fileTooLargeTitle", { name }),
          body:
            maxBytes < FILE_SIZE_LIMIT_CEILING_BYTES
              ? t("failureNotice.fileTooLargeAdvice", {
                  max,
                  ceiling: formatFileSize(FILE_SIZE_LIMIT_CEILING_BYTES),
                })
              : t("failureNotice.fileTooLargeAtCeilingAdvice", { max }),
        },
      }
    : {
        key: "file-read-failed",
        notice: {
          level: "error",
          title: t("failureNotice.fileReadTitle", { name }),
          body: t("failureNotice.fileReadAdvice"),
        },
      };
}

/** The desktop shell rejects a whole pick with one of these codes; they mean nothing to the user. */
const SHELL_READ_CODES: ReadonlySet<string> = new Set<FileDropError>([
  "readFailed",
  "tooLarge",
]);

/** The Open File picker, or files handed over by macOS, could not be read at all. */
export function openFilesFailureNotice(
  error: unknown,
  t: Translate,
): FailureNotice {
  return {
    key: "open-files",
    notice: {
      level: "error",
      title: t("failureNotice.openFilesTitle"),
      body: adviceWithDetail(
        t("failureNotice.openFilesAdvice"),
        SHELL_READ_CODES.has(String(error)) ? null : errorDetail(error),
        t,
      ),
    },
  };
}

/** The app could not start listening for files macOS hands over, so later ones would go unseen. */
export function openedFilesListenFailureNotice(
  error: unknown,
  t: Translate,
): FailureNotice {
  return {
    key: "opened-files-listen",
    notice: {
      level: "error",
      title: t("failureNotice.openedFilesListenTitle"),
      body: adviceWithDetail(
        t("failureNotice.openedFilesListenAdvice"),
        errorDetail(error),
        t,
      ),
    },
  };
}

/** The self-update failed; `detail` is what the updater reported, if anything. */
export function updateFailureNotice(
  detail: string | null,
  t: Translate,
): FailureNotice {
  return {
    key: "update",
    notice: {
      level: "error",
      title: t("failureNotice.updateTitle"),
      body: adviceWithDetail(
        t("failureNotice.updateAdvice"),
        detail === null ? null : errorDetail(detail),
        t,
      ),
    },
  };
}

/** An image of the session images popover could not be fetched for the Viewer. */
export function sessionImageFailureNotice(
  error: unknown,
  t: Translate,
): FailureNotice {
  return {
    key: "session-image",
    notice: {
      level: "error",
      title: t("failureNotice.sessionImageTitle"),
      body: adviceWithDetail(
        t("failureNotice.sessionImageAdvice"),
        errorDetail(error),
        t,
      ),
    },
  };
}

/** Files dropped on a terminal could not be pasted into its prompt. */
export function droppedFilesFailureNotice(
  error: unknown,
  t: Translate,
): FailureNotice {
  return {
    key: "dropped-files",
    notice: {
      level: "error",
      title: t("failureNotice.droppedFilesTitle"),
      body: adviceWithDetail(
        t("failureNotice.droppedFilesAdvice"),
        errorDetail(error),
        t,
      ),
    },
  };
}

/** Some items dropped on a terminal were left out because they are not files (folders, packages). */
export function droppedItemsSkippedNotice(
  count: number,
  t: Translate,
): FailureNotice {
  return {
    key: "dropped-items-skipped",
    notice: {
      level: "warn",
      title: t("failureNotice.droppedItemsSkippedTitle"),
      body: t("failureNotice.droppedItemsSkippedBody", { count }),
    },
  };
}

/** A text of the pasted texts popover could not be fetched to copy it or open it in the Viewer. */
export function pastedTextFailureNotice(
  error: unknown,
  t: Translate,
): FailureNotice {
  return {
    key: "pasted-text",
    notice: {
      level: "error",
      title: t("failureNotice.pastedTextTitle"),
      body: adviceWithDetail(
        t("failureNotice.pastedTextAdvice"),
        errorDetail(error),
        t,
      ),
    },
  };
}

/** A text of the pasted texts popover arrived but the clipboard would not take it. */
export function pastedTextCopyFailureNotice(
  error: unknown,
  t: Translate,
): FailureNotice {
  return {
    key: "pasted-text-copy",
    notice: {
      level: "error",
      title: t("failureNotice.pastedTextCopyTitle"),
      body: adviceWithDetail(
        t("failureNotice.pastedTextCopyAdvice"),
        errorDetail(error),
        t,
      ),
    },
  };
}

/** A commit of the commits popover could not be fetched to open it in the Viewer. */
export function commitPatchFailureNotice(
  error: unknown,
  t: Translate,
): FailureNotice {
  return {
    key: "commit-patch",
    notice: {
      level: "error",
      title: t("failureNotice.commitPatchTitle"),
      body: adviceWithDetail(
        t("failureNotice.commitPatchAdvice"),
        errorDetail(error),
        t,
      ),
    },
  };
}
