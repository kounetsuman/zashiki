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

import { SessionPastedTextsSection } from "./SessionPastedTextsSection.js";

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

function show(
  pastedTexts: PastedText[] = PASTED_TEXTS,
  onCopy = vi.fn(),
  onOpen = vi.fn(),
) {
  const { container } = render(
    <SessionPastedTextsSection
      pastedTexts={pastedTexts}
      onCopy={onCopy}
      onOpen={onOpen}
    />,
  );
  return { container, onCopy, onOpen };
}

function rows(section: HTMLElement): HTMLElement[] {
  return Array.from(section.querySelectorAll(".pt-row"));
}

describe("SessionPastedTextsSection", () => {
  it("has no tabs", () => {
    show();
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("lists the texts newest first by number, line count and time", () => {
    const { container } = show();
    const [newest, oldest] = rows(container);
    expect(within(newest as HTMLElement).getByText("#2 · 33行")).toBeTruthy();
    expect(within(newest as HTMLElement).getByText("09:30")).toBeTruthy();
    expect(within(oldest as HTMLElement).getByText("#1 · 1行")).toBeTruthy();
    expect(within(oldest as HTMLElement).getByText("09:11")).toBeTruthy();
  });

  it("previews the first lines of each text", () => {
    const { container } = show();
    const previews = rows(container).map((row) =>
      Array.from(row.querySelectorAll(".pt-preview-line")).map(
        (line) => line.textContent,
      ),
    );
    expect(previews).toEqual([["first line", "second line"], ["only line"]]);
  });

  it("leaves out the preview of an empty text", () => {
    const { container } = show([
      { ...(PASTED_TEXTS[0] as PastedText), lineCount: 0, preview: [] },
    ]);
    expect(rows(container)[0]?.querySelector(".pt-preview")).toBeNull();
  });

  it("says so when nothing has been pasted", () => {
    show([]);
    expect(
      screen.getByText("この会話にはまだテキストを貼り付けていません"),
    ).toBeTruthy();
  });

  it("copies a text or opens it in the Viewer from its row", () => {
    const { container, onCopy, onOpen } = show();
    const newest = rows(container)[0] as HTMLElement;
    fireEvent.click(
      within(newest).getByRole("button", { name: "テキストをコピー" }),
    );
    expect(onCopy).toHaveBeenCalledWith(PASTED_TEXTS[1]);
    fireEvent.click(
      within(newest).getByRole("button", { name: "Viewerで開く" }),
    );
    expect(onOpen).toHaveBeenCalledWith(PASTED_TEXTS[1]);
  });
});
