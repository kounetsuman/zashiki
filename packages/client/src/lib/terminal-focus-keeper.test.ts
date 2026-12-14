// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { keepTerminalFocus } from "./terminal-focus-keeper.js";

function terminalInput(hidden = false): HTMLTextAreaElement {
  const slot = document.createElement("div");
  slot.className = "terminal-slot";
  slot.hidden = hidden;
  const textarea = document.createElement("textarea");
  textarea.className = "xterm-helper-textarea";
  slot.append(textarea);
  document.body.append(slot);
  return textarea;
}

function field(): HTMLInputElement {
  const input = document.createElement("input");
  document.body.append(input);
  return input;
}

let detach: () => void;
let clock = 0;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  clock = 0;
  detach = keepTerminalFocus(document, window, () => clock).detach;
});

afterEach(() => {
  detach();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("keepTerminalFocus", () => {
  it("returns focus to a shown terminal input that lost it to nothing", () => {
    const input = terminalInput();
    input.focus();
    input.blur();
    vi.runAllTimers();
    expect(document.activeElement).toBe(input);
  });

  it("leaves focus where it went when it moved to another field", () => {
    const input = terminalInput();
    const other = field();
    input.focus();
    other.focus();
    vi.runAllTimers();
    expect(document.activeElement).toBe(other);
  });

  it("leaves focus off the terminal when the user pressed the pointer", () => {
    const input = terminalInput();
    input.focus();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    input.blur();
    vi.runAllTimers();
    expect(document.activeElement).toBe(document.body);
  });

  it("returns focus dropped after a press that never sent its release", () => {
    const input = terminalInput();
    input.focus();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    vi.runAllTimers();
    input.blur();
    vi.runAllTimers();
    expect(document.activeElement).toBe(input);
  });

  it("leaves focus off the terminal when the app is no longer focused", () => {
    const input = terminalInput();
    input.focus();
    input.blur();
    vi.mocked(document.hasFocus).mockReturnValue(false);
    vi.runAllTimers();
    expect(document.activeElement).toBe(document.body);
  });

  it("leaves focus off the terminal when the window lost focus", () => {
    const input = terminalInput();
    input.focus();
    input.blur();
    window.dispatchEvent(new Event("blur"));
    vi.runAllTimers();
    expect(document.activeElement).toBe(document.body);
  });

  it("leaves a terminal input in a hidden slot unfocused", () => {
    const input = terminalInput();
    input.focus();
    (input.parentElement as HTMLElement).hidden = true;
    input.blur();
    vi.runAllTimers();
    expect(document.activeElement).toBe(document.body);
  });

  it("ignores other elements losing focus", () => {
    const other = field();
    other.focus();
    other.blur();
    vi.runAllTimers();
    expect(document.activeElement).toBe(document.body);
  });

  it("stops returning focus when it keeps being dropped", () => {
    const input = terminalInput();
    input.focus();
    for (let i = 0; i < 6; i++) {
      input.blur();
      vi.runAllTimers();
    }
    expect(document.activeElement).toBe(document.body);
    clock += 2000;
    input.blur();
    input.focus();
    input.blur();
    vi.runAllTimers();
    expect(document.activeElement).toBe(input);
  });

  it("stops listening once detached", () => {
    detach();
    const input = terminalInput();
    input.focus();
    input.blur();
    vi.runAllTimers();
    expect(document.activeElement).toBe(document.body);
  });
});
