import type { SessionImage } from "@zashiki/shared";
import { describe, expect, it } from "vitest";

import {
  fmtImageTime,
  imageCaption,
  imageFileName,
  imagesInTab,
  imageTabCounts,
  sessionImageFile,
} from "./session-images.js";

function pasted(key: string, pasteNumber?: number): SessionImage {
  return {
    key,
    tab: "pasted",
    pasteNumber,
    source: "user",
    mediaType: "image/png",
    byteLength: 100,
  };
}

function seen(key: string, source: string, fileName?: string): SessionImage {
  return {
    key,
    tab: "ai_referenced",
    source,
    fileName,
    mediaType: "image/jpeg",
    byteLength: 100,
  };
}

describe("session images", () => {
  const images = [
    pasted("a", 1),
    seen("b", "Read", "before.png"),
    pasted("c", 2),
    seen("d", "mcp__playwright__browser_take_screenshot"),
  ];

  it("lists a tab's images newest first", () => {
    expect(imagesInTab(images, "pasted").map((i) => i.key)).toEqual(["c", "a"]);
    expect(imagesInTab(images, "ai_referenced").map((i) => i.key)).toEqual([
      "d",
      "b",
    ]);
  });

  it("counts each tab", () => {
    expect(imageTabCounts(images)).toEqual({ pasted: 2, ai_referenced: 2 });
    expect(imageTabCounts([])).toEqual({ pasted: 0, ai_referenced: 0 });
  });

  it("captions a pasted image by its number and a tool's by file, else tool", () => {
    expect(imageCaption(pasted("a", 3))).toBe("#3");
    expect(imageCaption(pasted("a"))).toBe("");
    expect(imageCaption(seen("b", "Read", "before.png"))).toBe("before.png");
    expect(imageCaption(seen("b", "Screenshot"))).toBe("Screenshot");
  });

  it("names the Viewer tab after the paste number or the file", () => {
    expect(imageFileName(pasted("a", 3))).toBe("Image #3.png");
    expect(imageFileName(pasted("a"))).toBe("Image.png");
    expect(imageFileName(seen("b", "Read", "before.png"))).toBe("before.png");
    expect(imageFileName(seen("b", "Screenshot"))).toBe("Screenshot.jpg");
  });

  it("makes the Viewer file from the image's name, type and time", () => {
    const file = sessionImageFile(
      { ...pasted("a", 1), timestamp: 1_000 },
      new Blob([new Uint8Array([1, 2])]),
    );
    expect([file.name, file.type, file.size, file.lastModified]).toEqual([
      "Image #1.png",
      "image/png",
      2,
      1_000,
    ]);
  });

  it("shows the local time as HH:MM, and nothing without one", () => {
    const at = new Date(2026, 11, 18, 9, 5, 30).getTime();
    expect(fmtImageTime(at)).toBe("09:05");
    expect(fmtImageTime(undefined)).toBe("");
  });
});
