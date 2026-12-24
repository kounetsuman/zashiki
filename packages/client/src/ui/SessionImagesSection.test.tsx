// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { SessionImage } from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionImagesSection } from "./SessionImagesSection.js";

afterEach(cleanup);

const AT_0911 = new Date(2026, 11, 18, 9, 11).getTime();
const AT_0930 = new Date(2026, 11, 18, 9, 30).getTime();

const IMAGES: SessionImage[] = [
  {
    key: "u1:0",
    tab: "pasted",
    pasteNumber: 1,
    source: "user",
    mediaType: "image/png",
    byteLength: 10,
    timestamp: AT_0911,
  },
  {
    key: "u2:0",
    tab: "ai_referenced",
    source: "Read",
    fileName: "before.png",
    mediaType: "image/png",
    byteLength: 10,
    timestamp: AT_0911,
  },
  {
    key: "u3:0",
    tab: "pasted",
    pasteNumber: 2,
    source: "user",
    mediaType: "image/jpeg",
    byteLength: 10,
    timestamp: AT_0930,
  },
  {
    key: "u4:0",
    tab: "ai_referenced",
    source: "mcp__playwright__browser_take_screenshot",
    mediaType: "image/png",
    byteLength: 10,
  },
];

function show(images: SessionImage[] = IMAGES, onOpen = vi.fn()) {
  const { container } = render(
    <SessionImagesSection
      images={images}
      imageUrl={(key) => `http://host/image?key=${key}`}
      onOpen={onOpen}
    />,
  );
  return { container, onOpen };
}

function captions(section: HTMLElement): string[] {
  return Array.from(section.querySelectorAll(".si-caption")).map(
    (caption) => caption.textContent ?? "",
  );
}

describe("SessionImagesSection", () => {
  it("shows the pasted images newest first, captioned by number and time", () => {
    const { container: section } = show();
    const pasted = screen.getByRole("tab", { name: /貼り付けた/ });
    expect(pasted.getAttribute("aria-selected")).toBe("true");
    expect(within(pasted).getByText("2")).toBeTruthy();
    expect(captions(section)).toEqual(["#209:30", "#109:11"]);
    const sources = Array.from(section.querySelectorAll("img")).map((img) =>
      img.getAttribute("src"),
    );
    expect(sources).toEqual([
      "http://host/image?key=u3:0",
      "http://host/image?key=u1:0",
    ]);
  });

  it("captions an image a tool returned by its file name, else the tool", () => {
    const { container: section } = show();
    fireEvent.click(screen.getByRole("tab", { name: /AIが見た/ }));
    expect(captions(section)).toEqual([
      "mcp__playwright__browser_take_screenshot",
      "before.png09:11",
    ]);
  });

  it("says so when a tab has no images", () => {
    show(IMAGES.filter((image) => image.tab === "pasted"));
    fireEvent.click(screen.getByRole("tab", { name: /AIが見た/ }));
    expect(
      screen.getByText("この会話でAIが見た画像はまだありません"),
    ).toBeTruthy();
  });

  it("opens a clicked thumbnail", () => {
    const { onOpen } = show();
    fireEvent.click(screen.getByRole("button", { name: "#1をViewerで開く" }));
    expect(onOpen).toHaveBeenCalledWith(IMAGES[0]);
  });
});
