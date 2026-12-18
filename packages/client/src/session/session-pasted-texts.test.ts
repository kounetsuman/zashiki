import type { PastedText } from "@zashiki/shared";
import { describe, expect, it } from "vitest";

import {
  pastedTextFileName,
  pastedTextsNewestFirst,
} from "./session-pasted-texts.js";

function pasted(key: string, pasteNumber: number): PastedText {
  return { key, pasteNumber, lineCount: 3, preview: ["a"], timestamp: 1 };
}

describe("pastedTextsNewestFirst", () => {
  it("puts the latest paste first without reordering the list it was given", () => {
    const oldestFirst = [pasted("1:1", 1), pasted("2:2", 2), pasted("3:3", 3)];
    expect(pastedTextsNewestFirst(oldestFirst).map((p) => p.key)).toEqual([
      "3:3",
      "2:2",
      "1:1",
    ]);
    expect(oldestFirst[0]?.key).toBe("1:1");
  });
});

describe("pastedTextFileName", () => {
  it("names the Viewer tab after the paste's number", () => {
    expect(pastedTextFileName(pasted("1:2", 2))).toBe("Pasted text #2.txt");
  });
});
