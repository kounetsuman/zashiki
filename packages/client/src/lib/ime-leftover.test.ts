// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { emptyTextareaAfterComposition } from "./ime-leftover.js";

describe("emptyTextareaAfterComposition", () => {
  let textarea: HTMLTextAreaElement;
  let detach: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    textarea = document.createElement("textarea");
    detach = emptyTextareaAfterComposition(textarea);
  });

  afterEach(() => {
    detach();
    vi.useRealTimers();
  });

  const convert = (text: string): void => {
    textarea.dispatchEvent(new CompositionEvent("compositionstart"));
    textarea.value += text;
    textarea.dispatchEvent(new CompositionEvent("compositionend"));
  };

  it("empties the converted text one tick after the conversion is confirmed", () => {
    convert("マージはできたけど");
    expect(textarea.value).toBe("マージはできたけど");
    vi.advanceTimersByTime(0);
    expect(textarea.value).toBe("");
  });

  it("leaves the text alone while a following conversion is still in progress", () => {
    convert("できたけど");
    textarea.dispatchEvent(new CompositionEvent("compositionstart"));
    textarea.value += "あ";
    vi.advanceTimersByTime(0);
    expect(textarea.value).toBe("できたけどあ");
  });

  it("empties after the next conversion is confirmed", () => {
    convert("できたけど");
    convert("あ");
    vi.advanceTimersByTime(0);
    expect(textarea.value).toBe("");
  });

  it("runs after a send xterm deferred from the same compositionend", () => {
    detach();
    textarea = document.createElement("textarea");
    const sent: string[] = [];
    textarea.addEventListener("compositionend", () => {
      setTimeout(() => sent.push(textarea.value), 0);
    });
    detach = emptyTextareaAfterComposition(textarea);
    convert("できたけど");
    vi.advanceTimersByTime(0);
    expect(sent).toEqual(["できたけど"]);
    expect(textarea.value).toBe("");
  });

  it("stops emptying once detached", () => {
    detach();
    convert("できたけど");
    vi.advanceTimersByTime(0);
    expect(textarea.value).toBe("できたけど");
  });
});
