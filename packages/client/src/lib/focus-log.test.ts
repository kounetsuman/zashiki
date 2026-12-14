// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { attachFocusLog, describeFocusTarget } from "./focus-log.js";
import type { ImeInputLogEntry } from "./ime-input-log.js";

const NOW = new Date("2026-12-14T00:00:00.000Z");

function slotWithTextarea(hidden: boolean): HTMLTextAreaElement {
  const slot = document.createElement("div");
  slot.className = "terminal-slot";
  slot.hidden = hidden;
  const textarea = document.createElement("textarea");
  textarea.className = "xterm-helper-textarea";
  slot.append(textarea);
  document.body.append(slot);
  return textarea;
}

function button(className: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.className = className;
  document.body.append(b);
  return b;
}

function recording(enabled = () => true) {
  const entries: ImeInputLogEntry[] = [];
  const handle = attachFocusLog(
    document,
    window,
    { input: (e) => entries.push(e) },
    enabled,
    () => NOW,
  );
  return { entries, detach: handle.detach };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("describeFocusTarget", () => {
  it("names nothing and the page body plainly", () => {
    expect(describeFocusTarget(null)).toBe("none");
    expect(describeFocusTarget(document.body)).toBe("body");
  });

  it("gives the tag and the first two classes", () => {
    expect(describeFocusTarget(button("session-org-new extra third"))).toBe(
      "button.session-org-new.extra",
    );
  });

  it("says whether a terminal's input sits in a hidden slot", () => {
    expect(describeFocusTarget(slotWithTextarea(false))).toBe(
      "textarea.xterm-helper-textarea in terminal slot",
    );
    expect(describeFocusTarget(slotWithTextarea(true))).toBe(
      "textarea.xterm-helper-textarea in hidden terminal slot",
    );
  });
});

describe("attachFocusLog", () => {
  it("records focus leaving the terminal for a button, with both sides", () => {
    const terminal = slotWithTextarea(false);
    const plus = button("session-org-new");
    terminal.focus();
    const { entries } = recording();
    plus.focus();
    expect(entries).toContainEqual(
      expect.objectContaining({
        at: NOW.toISOString(),
        event: "focusout",
        target: "textarea.xterm-helper-textarea in terminal slot",
        relatedTarget: "button.session-org-new",
      }),
    );
    expect(entries).toContainEqual(
      expect.objectContaining({
        event: "focusin",
        target: "button.session-org-new",
        relatedTarget: "textarea.xterm-helper-textarea in terminal slot",
      }),
    );
  });

  it("records the window losing and regaining focus, with what had focus", () => {
    const terminal = slotWithTextarea(false);
    terminal.focus();
    const { entries } = recording();
    window.dispatchEvent(new FocusEvent("blur"));
    window.dispatchEvent(new FocusEvent("focus"));
    expect(entries.map((e) => [e.event, e.target])).toEqual([
      ["window-blur", "textarea.xterm-helper-textarea in terminal slot"],
      ["window-focus", "textarea.xterm-helper-textarea in terminal slot"],
    ]);
  });

  it("records a key that lands outside the terminal, keeping the key off a text field", () => {
    const plus = button("session-org-new");
    const field = document.createElement("input");
    document.body.append(field);
    const { entries } = recording();
    plus.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", bubbles: true }),
    );
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", bubbles: true }),
    );
    expect(entries).toEqual([
      expect.objectContaining({
        event: "keydown-elsewhere",
        key: "a",
        target: "button.session-org-new",
      }),
      expect.objectContaining({ event: "keydown-elsewhere", target: "input" }),
    ]);
    expect(entries[1]).not.toHaveProperty("key");
  });

  it("leaves keys on a terminal's input to the terminal's own record", () => {
    const terminal = slotWithTextarea(false);
    const { entries } = recording();
    terminal.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", bubbles: true }),
    );
    expect(entries).toEqual([]);
  });

  it("records a key that lands in a hidden terminal's input, which the terminal's own record cannot tell apart", () => {
    const hidden = slotWithTextarea(true);
    const { entries } = recording();
    hidden.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", bubbles: true }),
    );
    expect(entries).toEqual([
      expect.objectContaining({
        event: "keydown-elsewhere",
        target: "textarea.xterm-helper-textarea in hidden terminal slot",
      }),
    ]);
  });

  it("records nothing while the switch is off, and nothing once detached", () => {
    const terminal = slotWithTextarea(false);
    const plus = button("session-org-new");
    const off = recording(() => false);
    plus.focus();
    terminal.focus();
    plus.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", bubbles: true }),
    );
    window.dispatchEvent(new FocusEvent("blur"));
    window.dispatchEvent(new FocusEvent("focus"));
    expect(off.entries).toEqual([]);
    off.detach();

    const on = recording();
    on.detach();
    plus.focus();
    window.dispatchEvent(new FocusEvent("blur"));
    expect(on.entries).toEqual([]);
  });
});
