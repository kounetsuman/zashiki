import { describe, expect, it, vi } from "vitest";
import {
  appearedPlaceholders,
  countPlaceholders,
  findPastePlaceholders,
  PasteStore,
  pastedLineCounts,
} from "./paste-placeholder.js";

function placeholderIn(text: string) {
  const [placeholder] = findPastePlaceholders(text);
  if (!placeholder) throw new Error(`no placeholder in ${text}`);
  return placeholder;
}

describe("findPastePlaceholders", () => {
  it("finds image and long-text placeholders with their offsets", () => {
    const line = "> 仕様 [Pasted text #1 +48 lines] 画面 [Image #2]";
    const found = findPastePlaceholders(line);
    expect(found).toEqual([
      {
        kind: "text",
        number: 1,
        lines: 48,
        text: "[Pasted text #1 +48 lines]",
        start: 5,
        end: 31,
      },
      { kind: "image", number: 2, text: "[Image #2]", start: 35, end: 45 },
    ]);
    for (const p of found) expect(line.slice(p.start, p.end)).toBe(p.text);
  });

  it("reads a long single-line text placeholder as zero lines", () => {
    expect(findPastePlaceholders("[Pasted text #3]")[0]).toMatchObject({
      kind: "text",
      number: 3,
      lines: 0,
    });
  });

  it("ignores text that only looks like a placeholder", () => {
    expect(findPastePlaceholders("[Image #] [Image 2] [Pasted text]")).toEqual(
      [],
    );
  });
});

describe("appearedPlaceholders", () => {
  it("returns only the placeholders added since the counts were taken", () => {
    const before = countPlaceholders(["old [Image #1]", "> draft"]);
    const after = ["old [Image #1]", "> draft [Image #1] [Image #2]"];
    expect(appearedPlaceholders(before, after).map((p) => p.text)).toEqual([
      "[Image #1]",
      "[Image #2]",
    ]);
  });

  it("returns nothing when the screen holds the same placeholders", () => {
    const screen = ["a [Image #1]", "b [Pasted text #2 +3 lines]"];
    expect(appearedPlaceholders(countPlaceholders(screen), screen)).toEqual([]);
  });
});

describe("pastedLineCounts", () => {
  it("counts line breaks the way Claude Code prints +M lines", () => {
    expect(pastedLineCounts("a\nb\nc")).toEqual([2]);
    expect(pastedLineCounts("a\r\nb\rc")).toEqual([2]);
  });

  it("also offers the count without trailing line breaks", () => {
    expect(pastedLineCounts("a\nb\n\n")).toEqual([3, 1]);
  });
});

describe("PasteStore", () => {
  const image = (url: string) => ({ kind: "image" as const, url, bytes: 1 });
  const imageAt = (number: number) => placeholderIn(`[Image #${number}]`);
  const textAt = (number: number, lines: number) =>
    placeholderIn(`[Pasted text #${number} +${lines} lines]`);

  it("keeps contents per Cockpit Terminal", () => {
    const store = new PasteStore(vi.fn());
    store.set("t1", imageAt(1), image("blob:a"));
    expect(store.get("t1", imageAt(1))).toEqual(image("blob:a"));
    expect(store.get("t2", imageAt(1))).toBeUndefined();
  });

  it("shows a text only for the placeholder with its line count", () => {
    const store = new PasteStore(vi.fn());
    store.set("t1", textAt(1, 4), { kind: "text", text: "x", lines: 4 });
    expect(store.get("t1", textAt(1, 4))).toMatchObject({ text: "x" });
    expect(store.get("t1", textAt(1, 5))).toBeUndefined();
    expect(store.get("t1", imageAt(1))).toBeUndefined();
  });

  it("revokes an image replaced by a later paste with the same number", () => {
    const revoke = vi.fn();
    const store = new PasteStore(revoke);
    store.set("t1", imageAt(1), image("blob:a"));
    store.set("t1", imageAt(1), image("blob:b"));
    expect(revoke).toHaveBeenCalledWith("blob:a");
    expect(store.get("t1", imageAt(1))).toEqual(image("blob:b"));
  });

  it("drops the oldest paste of any terminal past its cap and revokes everything on clear", () => {
    const revoke = vi.fn();
    const store = new PasteStore(revoke);
    store.set("closed", imageAt(1), image("blob:closed"));
    for (let n = 1; n <= 60; n++)
      store.set(`t${n % 3}`, imageAt(n), image(`blob:${n}`));
    expect(store.get("closed", imageAt(1))).toBeUndefined();
    expect(revoke).toHaveBeenCalledWith("blob:closed");
    expect(store.get("t1", imageAt(1))).toEqual(image("blob:1"));
    store.clear();
    expect(revoke).toHaveBeenCalledTimes(61);
  });
});
