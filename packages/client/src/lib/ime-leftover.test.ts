// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  dropCompositionEndWithoutStart,
  emptyTextareaAfterSend,
} from "./ime-leftover.js";

let root: HTMLDivElement;
let textarea: HTMLTextAreaElement;

beforeEach(() => {
  vi.useFakeTimers();
  root = document.createElement("div");
  textarea = document.createElement("textarea");
  root.append(textarea);
  document.body.append(root);
});

afterEach(() => {
  root.remove();
  vi.useRealTimers();
});

const compositionStart = (): void => {
  textarea.dispatchEvent(
    new CompositionEvent("compositionstart", { bubbles: true }),
  );
};
const compositionEnd = (): void => {
  textarea.dispatchEvent(
    new CompositionEvent("compositionend", { bubbles: true }),
  );
};
const keydown = (): void => {
  textarea.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true }));
};

describe("dropCompositionEndWithoutStart", () => {
  let reachedTextarea: number;
  let detach: () => void;

  beforeEach(() => {
    reachedTextarea = 0;
    textarea.addEventListener("compositionend", () => reachedTextarea++);
    detach = dropCompositionEndWithoutStart(root, textarea);
  });

  afterEach(() => detach());

  it("passes the compositionend that closes a composition", () => {
    compositionStart();
    compositionEnd();
    expect(reachedTextarea).toBe(1);
  });

  it("stops a compositionend that arrives with no composition open", () => {
    compositionEnd();
    expect(reachedTextarea).toBe(0);
  });

  it("stops a second compositionend after the composition already closed", () => {
    compositionStart();
    compositionEnd();
    compositionEnd();
    expect(reachedTextarea).toBe(1);
  });

  it("still lets other listeners on the root see the stopped event", () => {
    const seenOnRoot: string[] = [];
    root.addEventListener(
      "compositionend",
      (ev) => seenOnRoot.push(ev.type),
      true,
    );
    compositionEnd();
    expect(seenOnRoot).toEqual(["compositionend"]);
    expect(reachedTextarea).toBe(0);
  });

  it("stops nothing once detached", () => {
    detach();
    compositionEnd();
    expect(reachedTextarea).toBe(1);
  });
});

describe("emptyTextareaAfterSend", () => {
  let emptier: ReturnType<typeof emptyTextareaAfterSend>;

  beforeEach(() => {
    emptier = emptyTextareaAfterSend(root, textarea);
  });

  afterEach(() => emptier.detach());

  it("empties the textarea one tick after something was sent", () => {
    textarea.value = "マージはできたけど";
    emptier.afterSend();
    expect(textarea.value).toBe("マージはできたけど");
    vi.advanceTimersByTime(0);
    expect(textarea.value).toBe("");
  });

  it("runs after a send xterm deferred from the same compositionend", () => {
    const sent: string[] = [];
    textarea.addEventListener("compositionend", () => {
      setTimeout(() => {
        sent.push(textarea.value);
        emptier.afterSend();
      }, 0);
    });
    compositionStart();
    textarea.value = "できたけど";
    compositionEnd();
    vi.runAllTimers();
    expect(sent).toEqual(["できたけど"]);
    expect(textarea.value).toBe("");
  });

  it("leaves the text alone while a composition is in progress", () => {
    textarea.value = "できたけど";
    emptier.afterSend();
    compositionStart();
    textarea.value += "あ";
    vi.advanceTimersByTime(0);
    expect(textarea.value).toBe("できたけどあ");
  });

  it("empties again after the next send once the composition is confirmed", () => {
    compositionStart();
    textarea.value = "あ";
    compositionEnd();
    emptier.afterSend();
    vi.advanceTimersByTime(0);
    expect(textarea.value).toBe("");
  });

  it("waits for the next send when a key is pressed before the tick", () => {
    textarea.value = "a";
    emptier.afterSend();
    keydown();
    textarea.value += "b";
    vi.advanceTimersByTime(0);
    expect(textarea.value).toBe("ab");
    emptier.afterSend();
    vi.advanceTimersByTime(0);
    expect(textarea.value).toBe("");
  });

  it("stops emptying once detached", () => {
    textarea.value = "できたけど";
    emptier.afterSend();
    emptier.detach();
    vi.advanceTimersByTime(0);
    expect(textarea.value).toBe("できたけど");
  });
});
