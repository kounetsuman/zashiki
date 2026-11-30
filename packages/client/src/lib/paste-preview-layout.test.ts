import { describe, expect, it } from "vitest";
import {
  formatBytes,
  previewPlacement,
  rowText,
} from "./paste-preview-layout.js";

describe("rowText", () => {
  it("maps offsets after wide characters to their columns", () => {
    const cells = [
      { chars: "画", width: 2 },
      { chars: "", width: 0 },
      { chars: " ", width: 1 },
      { chars: "[", width: 1 },
    ];
    expect(rowText(cells)).toEqual({ text: "画 [", columnOf: [0, 2, 3] });
  });

  it("reads an empty cell as a space", () => {
    expect(
      rowText([
        { chars: "", width: 1 },
        { chars: "a", width: 1 },
      ]),
    ).toEqual({
      text: " a",
      columnOf: [0, 1],
    });
  });
});

describe("previewPlacement", () => {
  const viewport = { width: 1200, height: 800 };
  const size = { width: 560, height: 330 };

  it("opens above the placeholder, centered on it", () => {
    const anchor = { left: 500, right: 700, top: 600, bottom: 620 };
    expect(previewPlacement(anchor, viewport, size)).toEqual({
      left: 320,
      width: 560,
      bottom: 208,
      maxHeight: 584,
    });
  });

  it("opens below when the room above is the smaller and cannot fit it", () => {
    const anchor = { left: 500, right: 700, top: 100, bottom: 120 };
    expect(previewPlacement(anchor, viewport, size)).toMatchObject({
      top: 128,
      maxHeight: 664,
    });
  });

  it("stays inside the viewport near an edge and on a narrow window", () => {
    const anchor = { left: 1150, right: 1190, top: 600, bottom: 620 };
    expect(previewPlacement(anchor, viewport, size).left).toBe(632);
    expect(
      previewPlacement(anchor, { width: 400, height: 800 }, size),
    ).toMatchObject({ left: 8, width: 384 });
  });
});

describe("formatBytes", () => {
  it("prints bytes, kilobytes and megabytes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2150)).toBe("2.1 KB");
    expect(formatBytes(319_488)).toBe("312 KB");
    expect(formatBytes(3_500_000)).toBe("3.3 MB");
  });
});
