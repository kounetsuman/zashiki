import { FILE_SIZE_LIMIT_CEILING_BYTES } from "@zashiki/shared";
import { describe, expect, it } from "vitest";

import {
  commitPatchFailureNotice,
  droppedFilesFailureNotice,
  droppedItemsSkippedNotice,
  fsFailureNotice,
  InvalidFileNameError,
  openedFilesListenFailureNotice,
  openFilesFailureNotice,
  openInEditorFailureNotice,
  pastedTextCopyFailureNotice,
  pastedTextFailureNotice,
  sessionImageFailureNotice,
  unreadableFileNotice,
  updateFailureNotice,
} from "./failure-notices.js";

const MIB = 1024 * 1024;

const t = (key: string, opts?: Record<string, unknown>): string =>
  opts ? `${key} ${JSON.stringify(opts)}` : key;

describe("fsFailureNotice", () => {
  it("names the operation and file in the title and keeps the raw error as detail", () => {
    const { key, notice } = fsFailureNotice(
      "rename",
      "a.ts",
      new Error("/api/fs/rename: destination exists"),
      t,
    );

    expect(key).toBe("fs-rename");
    expect(notice).toEqual({
      level: "error",
      title: t("failureNotice.renameTitle", { name: "a.ts" }),
      body: `failureNotice.renameAdvice ${t("failureNotice.detail", {
        detail: "/api/fs/rename: destination exists",
      })}`,
    });
  });

  it("gives each operation its own key so one failure does not hide another", () => {
    const keys = (["reveal", "rename"] as const).map(
      (op) => fsFailureNotice(op, "a.ts", new Error("x"), t).key,
    );

    expect(new Set(keys).size).toBe(2);
  });

  it("leaves the detail out when the error has no text", () => {
    const { notice } = fsFailureNotice("reveal", "a.ts", new Error(""), t);

    expect(notice.body).toBe("failureNotice.revealAdvice");
  });

  it("says why a new name was refused instead of showing a detail", () => {
    const { key, notice } = fsFailureNotice(
      "rename",
      "a.ts",
      new InvalidFileNameError("b/c.ts"),
      t,
    );

    expect(key).toBe("fs-rename");
    expect(notice.body).toBe(
      t("failureNotice.invalidNameAdvice", { newName: "b/c.ts" }),
    );
  });

  it("uses a non-Error rejection value as the detail", () => {
    const { notice } = fsFailureNotice("reveal", "a.ts", "no finder", t);

    expect(notice.body).toBe(
      `failureNotice.revealAdvice ${t("failureNotice.detail", {
        detail: "no finder",
      })}`,
    );
  });
});

describe("openInEditorFailureNotice", () => {
  it("names the file under its own key, with the error as detail", () => {
    expect(
      openInEditorFailureNotice("a.ts", new Error("no editor"), t),
    ).toEqual({
      key: "git-open",
      notice: {
        level: "error",
        title: t("failureNotice.openInEditorTitle", { name: "a.ts" }),
        body: `failureNotice.openInEditorAdvice ${t("failureNotice.detail", {
          detail: "no editor",
        })}`,
      },
    });
  });
});

describe("unreadableFileNotice", () => {
  it("reports a too-large file as a failure: it exceeds the limit, which Settings can raise to the ceiling", () => {
    expect(unreadableFileNotice("big.log", "tooLarge", 5 * MIB, t)).toEqual({
      key: "file-too-large",
      notice: {
        level: "error",
        sticky: false,
        title: t("failureNotice.fileTooLargeTitle", { name: "big.log" }),
        body: t("failureNotice.fileTooLargeAdvice", {
          max: "5 MB",
          ceiling: "1024 MB",
        }),
      },
    });
  });

  it("only suggests another app once the limit is already at the ceiling", () => {
    const { notice } = unreadableFileNotice(
      "big.log",
      "tooLarge",
      FILE_SIZE_LIMIT_CEILING_BYTES,
      t,
    );

    expect(notice.body).toBe(
      t("failureNotice.fileTooLargeAtCeilingAdvice", { max: "1024 MB" }),
    );
  });

  it("reports an unreadable file as an error under its own key", () => {
    expect(unreadableFileNotice("a.txt", "readFailed", 5 * MIB, t)).toEqual({
      key: "file-read-failed",
      notice: {
        level: "error",
        title: t("failureNotice.fileReadTitle", { name: "a.txt" }),
        body: "failureNotice.fileReadAdvice",
      },
    });
  });
});

describe("openFilesFailureNotice", () => {
  it("says the files could not be opened, with the error as detail", () => {
    expect(openFilesFailureNotice(new Error("dialog crashed"), t)).toEqual({
      key: "open-files",
      notice: {
        level: "error",
        title: "failureNotice.openFilesTitle",
        body: `failureNotice.openFilesAdvice ${t("failureNotice.detail", {
          detail: "dialog crashed",
        })}`,
      },
    });
  });

  it.each(["readFailed", "tooLarge"])(
    "leaves out the desktop shell's %s code as detail",
    (code) => {
      expect(openFilesFailureNotice(code, t).notice.body).toBe(
        "failureNotice.openFilesAdvice",
      );
    },
  );
});

describe("openedFilesListenFailureNotice", () => {
  it("is kept apart from a failure to open the files themselves", () => {
    const listen = openedFilesListenFailureNotice(new Error("denied"), t);

    expect(listen.key).not.toBe(openFilesFailureNotice("x", t).key);
    expect(listen.notice).toEqual({
      level: "error",
      title: "failureNotice.openedFilesListenTitle",
      body: `failureNotice.openedFilesListenAdvice ${t("failureNotice.detail", {
        detail: "denied",
      })}`,
    });
  });
});

describe("updateFailureNotice", () => {
  it("adds what the updater reported as detail", () => {
    const { key, notice } = updateFailureNotice("offline", t);

    expect(key).toBe("update");
    expect(notice.level).toBe("error");
    expect(notice.title).toBe("failureNotice.updateTitle");
    expect(notice.body).toBe(
      `failureNotice.updateAdvice ${t("failureNotice.detail", {
        detail: "offline",
      })}`,
    );
  });

  it("gives only the advice when the updater reported nothing", () => {
    expect(updateFailureNotice(null, t).notice.body).toBe(
      "failureNotice.updateAdvice",
    );
  });
});

describe("sessionImageFailureNotice", () => {
  it("says the image could not be opened, with the error as detail", () => {
    expect(sessionImageFailureNotice(new Error("HTTP 404"), t)).toEqual({
      key: "session-image",
      notice: {
        level: "error",
        title: "failureNotice.sessionImageTitle",
        body: `failureNotice.sessionImageAdvice ${t("failureNotice.detail", {
          detail: "HTTP 404",
        })}`,
      },
    });
  });
});

describe("pastedTextFailureNotice", () => {
  it("says the pasted text could not be read, with the error as detail", () => {
    expect(pastedTextFailureNotice(new Error("HTTP 404"), t)).toEqual({
      key: "pasted-text",
      notice: {
        level: "error",
        title: "failureNotice.pastedTextTitle",
        body: `failureNotice.pastedTextAdvice ${t("failureNotice.detail", {
          detail: "HTTP 404",
        })}`,
      },
    });
  });
});

describe("pastedTextCopyFailureNotice", () => {
  it("says the pasted text could not be copied, with the error as detail", () => {
    expect(pastedTextCopyFailureNotice(new Error("denied"), t)).toEqual({
      key: "pasted-text-copy",
      notice: {
        level: "error",
        title: "failureNotice.pastedTextCopyTitle",
        body: `failureNotice.pastedTextCopyAdvice ${t("failureNotice.detail", {
          detail: "denied",
        })}`,
      },
    });
  });
});

describe("commitPatchFailureNotice", () => {
  it("says the commit could not be read, with the error as detail", () => {
    expect(commitPatchFailureNotice(new Error("HTTP 404"), t)).toEqual({
      key: "commit-patch",
      notice: {
        level: "error",
        title: "failureNotice.commitPatchTitle",
        body: `failureNotice.commitPatchAdvice ${t("failureNotice.detail", {
          detail: "HTTP 404",
        })}`,
      },
    });
  });
});

describe("droppedFilesFailureNotice", () => {
  it("says the dropped files could not be pasted, with the error as detail", () => {
    expect(droppedFilesFailureNotice(new Error("HTTP 400"), t)).toEqual({
      key: "dropped-files",
      notice: {
        level: "error",
        title: "failureNotice.droppedFilesTitle",
        body: `failureNotice.droppedFilesAdvice ${t("failureNotice.detail", {
          detail: "HTTP 400",
        })}`,
      },
    });
  });
});

describe("droppedItemsSkippedNotice", () => {
  it("says how many dropped items were left out as a warning", () => {
    expect(droppedItemsSkippedNotice(2, t)).toEqual({
      key: "dropped-items-skipped",
      notice: {
        level: "warn",
        title: "failureNotice.droppedItemsSkippedTitle",
        body: t("failureNotice.droppedItemsSkippedBody", { count: 2 }),
      },
    });
  });
});
