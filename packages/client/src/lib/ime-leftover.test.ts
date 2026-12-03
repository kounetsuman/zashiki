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
const keyup = (): void => {
  textarea.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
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

  const typeKeySentOnKeydown = (char: string): void => {
    keydown();
    emptier.afterSend();
    textarea.value += char;
    keyup();
  };

  it("empties the textarea as soon as something is sent", () => {
    textarea.value = "マージはできたけど";
    emptier.afterSend();
    expect(textarea.value).toBe("");
  });

  it("empties on keyup the character the browser inserts after a sent key", () => {
    textarea.value = "";
    keydown();
    emptier.afterSend();
    textarea.value += "f";
    expect(textarea.value).toBe("f");
    keyup();
    expect(textarea.value).toBe("");
  });

  it("does not empty on keyup when nothing was sent since the last keyup", () => {
    typeKeySentOnKeydown("f");
    textarea.value = "x";
    keyup();
    expect(textarea.value).toBe("x");
  });

  it("leaves an open conversion alone when something is sent during it", () => {
    compositionStart();
    textarea.value = "あ";
    emptier.afterSend();
    keyup();
    expect(textarea.value).toBe("あ");
  });

  it("lets xterm read a confirmed conversion before emptying", () => {
    emptier.detach();
    const sent: string[] = [];
    textarea.addEventListener("compositionend", () => {
      setTimeout(() => {
        sent.push(textarea.value);
        emptier.afterSend();
      }, 0);
    });
    emptier = emptyTextareaAfterSend(root, textarea);
    compositionStart();
    textarea.value = "できたけど";
    emptier.afterSend();
    compositionEnd();
    vi.runAllTimers();
    expect(sent).toEqual(["できたけど"]);
    expect(textarea.value).toBe("");
  });

  it("stops emptying on keyup once detached", () => {
    keydown();
    emptier.afterSend();
    emptier.detach();
    textarea.value += "f";
    keyup();
    expect(textarea.value).toBe("f");
  });
});
