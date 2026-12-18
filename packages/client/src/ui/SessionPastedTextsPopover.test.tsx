// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { PastedText } from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionStatusFooter } from "./SessionStatusFooter.js";

afterEach(cleanup);

const AT_0911 = new Date(2026, 11, 18, 9, 11).getTime();
const AT_0930 = new Date(2026, 11, 18, 9, 30).getTime();

const PASTED_TEXTS: PastedText[] = [
  {
    key: `${AT_0911}:1`,
    pasteNumber: 1,
    lineCount: 1,
    preview: ["only line"],
    timestamp: AT_0911,
  },
  {
    key: `${AT_0930}:2`,
    pasteNumber: 2,
    lineCount: 33,
    preview: ["first line", "second line"],
    timestamp: AT_0930,
  },
];

function pastedTextsButton() {
  return screen.getByRole("button", { name: "貼り付けたテキスト" });
}

function popover() {
  return screen.queryByRole("dialog", { name: "貼り付けたテキスト" });
}

function open(
  pastedTexts: PastedText[] = PASTED_TEXTS,
  handlers: {
    onCopyPastedText?: (pastedText: PastedText) => void;
    onOpenPastedText?: (pastedText: PastedText) => void;
    onPastedTextsClosed?: () => void;
  } = {},
) {
  render(
    <SessionStatusFooter
      usage={null}
      pastedTexts={pastedTexts}
      onCopyPastedText={handlers.onCopyPastedText}
      onOpenPastedText={handlers.onOpenPastedText ?? vi.fn()}
      onPastedTextsClosed={handlers.onPastedTextsClosed}
    />,
  );
  fireEvent.click(pastedTextsButton());
}

function rows(): HTMLElement[] {
  return Array.from((popover() as HTMLElement).querySelectorAll(".pt-row"));
}

describe("pasted texts button", () => {
  it("shows how many texts were pasted", () => {
    render(
      <SessionStatusFooter
        usage={null}
        pastedTexts={PASTED_TEXTS}
        onOpenPastedText={vi.fn()}
      />,
    );
    expect(within(pastedTextsButton()).getByText("2")).toBeTruthy();
  });

  it("is not offered without a way to open a text", () => {
    render(<SessionStatusFooter usage={null} pastedTexts={PASTED_TEXTS} />);
    expect(
      screen.queryByRole("button", { name: "貼り付けたテキスト" }),
    ).toBeNull();
  });

  it("toggles the popover and marks itself pressed while it is open", () => {
    open();
    expect(popover()).not.toBeNull();
    expect(pastedTextsButton().getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(pastedTextsButton());
    expect(popover()).toBeNull();
    expect(pastedTextsButton().getAttribute("aria-expanded")).toBe("false");
  });

  it("hands focus back to the terminal however it closes", () => {
    const closeBy = [
      () => fireEvent.click(screen.getByRole("button", { name: "閉じる" })),
      () => fireEvent.click(pastedTextsButton()),
      () => fireEvent.keyDown(popover() as HTMLElement, { key: "Escape" }),
    ];
    for (const close of closeBy) {
      const onPastedTextsClosed = vi.fn();
      open(PASTED_TEXTS, { onPastedTextsClosed });
      close();
      expect(popover()).toBeNull();
      expect(onPastedTextsClosed).toHaveBeenCalledOnce();
      cleanup();
    }
  });
});

describe("SessionPastedTextsPopover", () => {
  it("takes focus when it opens and has no tabs", () => {
    open();
    expect(document.activeElement).toBe(popover());
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("lists the texts newest first by number, line count and time", () => {
    open();
    const [newest, oldest] = rows();
    expect(within(newest as HTMLElement).getByText("#2 · 33行")).toBeTruthy();
    expect(within(newest as HTMLElement).getByText("09:30")).toBeTruthy();
    expect(within(oldest as HTMLElement).getByText("#1 · 1行")).toBeTruthy();
    expect(within(oldest as HTMLElement).getByText("09:11")).toBeTruthy();
  });

  it("previews the first lines of each text", () => {
    open();
    const previews = rows().map((row) =>
      Array.from(row.querySelectorAll(".pt-preview-line")).map(
        (line) => line.textContent,
      ),
    );
    expect(previews).toEqual([["first line", "second line"], ["only line"]]);
  });

  it("leaves out the preview of an empty text", () => {
    open([{ ...(PASTED_TEXTS[0] as PastedText), lineCount: 0, preview: [] }]);
    expect(rows()[0]?.querySelector(".pt-preview")).toBeNull();
  });

  it("says so when nothing has been pasted", () => {
    open([]);
    expect(
      screen.getByText("この会話にはまだテキストを貼り付けていません"),
    ).toBeTruthy();
  });

  it("copies a text or opens it in the Viewer from its row", () => {
    const onCopyPastedText = vi.fn();
    const onOpenPastedText = vi.fn();
    open(PASTED_TEXTS, { onCopyPastedText, onOpenPastedText });
    const newest = rows()[0] as HTMLElement;
    fireEvent.click(
      within(newest).getByRole("button", { name: "テキストをコピー" }),
    );
    expect(onCopyPastedText).toHaveBeenCalledWith(PASTED_TEXTS[1]);
    fireEvent.click(
      within(newest).getByRole("button", { name: "Viewerで開く" }),
    );
    expect(onOpenPastedText).toHaveBeenCalledWith(PASTED_TEXTS[1]);
  });
});
