import { describe, expect, it, vi } from "vitest";
import {
  handleTerminalKey,
  isImagePasteKey,
  type TerminalKeyDeps,
} from "./terminal-key-handler.js";

function deps(overrides: Partial<TerminalKeyDeps> = {}): TerminalKeyDeps {
  return {
    getSelection: () => "",
    input: vi.fn(),
    clipboardEditEnabled: true,
    toggleFind: vi.fn(),
    openClipboardEdit: vi.fn(),
    holdClaudeExit: () => false,
    ...overrides,
  };
}

function key(init: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    type: "keydown",
    isComposing: false,
    keyCode: 0,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    preventDefault: vi.fn(),
    ...init,
  } as KeyboardEvent;
}

describe("isImagePasteKey", () => {
  const key = (
    init: Partial<
      Pick<
        KeyboardEvent,
        "key" | "repeat" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
      >
    >,
    type = "keydown",
  ) => ({
    type,
    key: "",
    repeat: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...init,
  });

  it("is Ctrl+V pressed once", () => {
    expect(isImagePasteKey(key({ key: "v", ctrlKey: true }))).toBe(true);
  });

  it("is not Cmd+V, a held repeat, a release, or Ctrl+V with another modifier", () => {
    expect(isImagePasteKey(key({ key: "v", metaKey: true }))).toBe(false);
    expect(
      isImagePasteKey(key({ key: "v", ctrlKey: true, repeat: true })),
    ).toBe(false);
    expect(isImagePasteKey(key({ key: "v", ctrlKey: true }, "keyup"))).toBe(
      false,
    );
    expect(
      isImagePasteKey(key({ key: "v", ctrlKey: true, shiftKey: true })),
    ).toBe(false);
  });
});

describe("handleTerminalKey", () => {
  it("passes through non-keydown events", () => {
    expect(handleTerminalKey(key({ type: "keyup" }), deps())).toBe(true);
  });

  it("passes through during IME composition (isComposing or keyCode 229)", () => {
    expect(handleTerminalKey(key({ isComposing: true }), deps())).toBe(true);
    expect(handleTerminalKey(key({ keyCode: 229 }), deps())).toBe(true);
  });

  it("toggles the find bar on Cmd+F and intercepts", () => {
    const d = deps();
    const e = key({ key: "f", metaKey: true });
    expect(handleTerminalKey(e, d)).toBe(false);
    expect(d.toggleFind).toHaveBeenCalledOnce();
    expect(e.preventDefault).toHaveBeenCalledOnce();
  });

  it("does not treat Ctrl+F or Cmd+Shift+F as find", () => {
    expect(handleTerminalKey(key({ key: "f", ctrlKey: true }), deps())).toBe(
      true,
    );
    expect(
      handleTerminalKey(
        key({ key: "f", metaKey: true, shiftKey: true }),
        deps(),
      ),
    ).toBe(true);
  });

  it("opens the clipboard-edit modal on Cmd+C when the selection warrants it", () => {
    const d = deps({ getSelection: () => "line1\nline2" });
    const e = key({ key: "c", metaKey: true });
    expect(handleTerminalKey(e, d)).toBe(false);
    expect(d.openClipboardEdit).toHaveBeenCalledWith("line1\nline2");
  });

  it("opens the clipboard-edit modal for a single-line selection too", () => {
    const d = deps({ getSelection: () => "oneline" });
    expect(handleTerminalKey(key({ key: "c", metaKey: true }), d)).toBe(false);
    expect(d.openClipboardEdit).toHaveBeenCalledWith("oneline");
  });

  it("passes Cmd+C through when nothing is selected", () => {
    const d = deps({ getSelection: () => "" });
    expect(handleTerminalKey(key({ key: "c", metaKey: true }), d)).toBe(true);
    expect(d.openClipboardEdit).not.toHaveBeenCalled();
  });

  it("passes Cmd+C through when the clipboard-edit modal is disabled", () => {
    const d = deps({
      getSelection: () => "line1\nline2",
      clipboardEditEnabled: false,
    });
    expect(handleTerminalKey(key({ key: "c", metaKey: true }), d)).toBe(true);
    expect(d.openClipboardEdit).not.toHaveBeenCalled();
  });

  it("sends a meta-return for Shift+Enter and intercepts", () => {
    const d = deps();
    expect(handleTerminalKey(key({ key: "Enter", shiftKey: true }), d)).toBe(
      false,
    );
    expect(d.input).toHaveBeenCalledWith("\x1b\r");
  });

  it("maps Cmd+Right/Left to end/beginning of line", () => {
    const right = deps();
    expect(
      handleTerminalKey(key({ key: "ArrowRight", metaKey: true }), right),
    ).toBe(false);
    expect(right.input).toHaveBeenCalledWith("\x05");

    const left = deps();
    expect(
      handleTerminalKey(key({ key: "ArrowLeft", metaKey: true }), left),
    ).toBe(false);
    expect(left.input).toHaveBeenCalledWith("\x01");
  });

  it("intercepts Ctrl+C / Ctrl+D the exit guard takes over", () => {
    const holdClaudeExit = vi.fn(() => true);
    const d = deps({ holdClaudeExit });
    const e = key({ key: "c", keyCode: 67, ctrlKey: true });
    expect(handleTerminalKey(e, d)).toBe(false);
    expect(e.preventDefault).toHaveBeenCalledOnce();
    expect(
      handleTerminalKey(key({ key: "d", keyCode: 68, ctrlKey: true }), d),
    ).toBe(false);
    expect(holdClaudeExit.mock.calls).toEqual([["\x03"], ["\x04"]]);
  });

  it("passes Ctrl+C / Ctrl+D through when the exit guard lets them go", () => {
    const d = deps();
    expect(
      handleTerminalKey(key({ key: "c", keyCode: 67, ctrlKey: true }), d),
    ).toBe(true);
    expect(
      handleTerminalKey(key({ key: "d", keyCode: 68, ctrlKey: true }), d),
    ).toBe(true);
  });

  it("passes ordinary keys through", () => {
    const d = deps();
    expect(handleTerminalKey(key({ key: "a" }), d)).toBe(true);
    expect(d.input).not.toHaveBeenCalled();
  });
});
