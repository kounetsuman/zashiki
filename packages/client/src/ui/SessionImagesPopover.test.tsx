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

import { SessionStatusFooter } from "./SessionStatusFooter.js";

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

function imagesButton() {
  return screen.getByRole("button", { name: "画像" });
}

function popover() {
  return screen.queryByRole("dialog", { name: "画像" });
}

function open(
  images: SessionImage[] = IMAGES,
  onOpenImage = vi.fn(),
  onImagesClosed = vi.fn(),
) {
  render(
    <SessionStatusFooter
      usage={null}
      images={images}
      imageUrl={(key) => `http://host/image?key=${key}`}
      onOpenImage={onOpenImage}
      onImagesClosed={onImagesClosed}
    />,
  );
  fireEvent.click(imagesButton());
  return onOpenImage;
}

function captions(): string[] {
  return Array.from(
    (popover() as HTMLElement).querySelectorAll(".si-caption"),
  ).map((caption) => caption.textContent ?? "");
}

describe("session images button", () => {
  it("shows how many images both tabs hold", () => {
    render(
      <SessionStatusFooter
        usage={null}
        images={IMAGES}
        imageUrl={(key) => key}
      />,
    );
    expect(within(imagesButton()).getByText("4")).toBeTruthy();
  });

  it("is not offered without a way to load the images", () => {
    render(<SessionStatusFooter usage={null} images={IMAGES} />);
    expect(screen.queryByRole("button", { name: "画像" })).toBeNull();
  });

  it("toggles the popover and marks itself pressed while it is open", () => {
    open();
    expect(popover()).not.toBeNull();
    expect(imagesButton().getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(imagesButton());
    expect(popover()).toBeNull();
    expect(imagesButton().getAttribute("aria-expanded")).toBe("false");
  });

  it("hands focus back to the terminal however it closes", () => {
    const closeBy = [
      () => fireEvent.click(screen.getByRole("button", { name: "閉じる" })),
      () => fireEvent.click(imagesButton()),
      () => fireEvent.keyDown(popover() as HTMLElement, { key: "Escape" }),
    ];
    for (const close of closeBy) {
      const onImagesClosed = vi.fn();
      open(IMAGES, vi.fn(), onImagesClosed);
      close();
      expect(popover()).toBeNull();
      expect(onImagesClosed).toHaveBeenCalledOnce();
      cleanup();
    }
  });
});

describe("SessionImagesPopover", () => {
  it("takes focus when it opens", () => {
    open();
    expect(document.activeElement).toBe(popover());
  });

  it("shows the pasted images newest first, captioned by number and time", () => {
    open();
    const pasted = screen.getByRole("tab", { name: /貼り付けた/ });
    expect(pasted.getAttribute("aria-selected")).toBe("true");
    expect(within(pasted).getByText("2")).toBeTruthy();
    expect(captions()).toEqual(["#209:30", "#109:11"]);
    const sources = Array.from(
      (popover() as HTMLElement).querySelectorAll("img"),
    ).map((img) => img.getAttribute("src"));
    expect(sources).toEqual([
      "http://host/image?key=u3:0",
      "http://host/image?key=u1:0",
    ]);
  });

  it("captions an image a tool returned by its file name, else the tool", () => {
    open();
    fireEvent.click(screen.getByRole("tab", { name: /AIが見た/ }));
    expect(captions()).toEqual([
      "mcp__playwright__browser_take_screenshot",
      "before.png09:11",
    ]);
  });

  it("says so when a tab has no images", () => {
    open(IMAGES.filter((image) => image.tab === "pasted"));
    fireEvent.click(screen.getByRole("tab", { name: /AIが見た/ }));
    expect(
      screen.getByText("この会話でAIが見た画像はまだありません"),
    ).toBeTruthy();
  });

  it("opens a clicked thumbnail", () => {
    const onOpenImage = open();
    fireEvent.click(screen.getByRole("button", { name: "#1をViewerで開く" }));
    expect(onOpenImage).toHaveBeenCalledWith(IMAGES[0]);
  });
});
