import { type ExitKey, exitKeyOf } from "../lib/claude-exit-guard.js";
import { shouldOpenClipboardEditModal } from "../lib/clipboard-edit-modal.js";

export interface TerminalKeyDeps {
  getSelection(): string;
  input(data: string): void;
  clipboardEditEnabled: boolean;
  toggleFind(): void;
  openClipboardEdit(text: string): void;
  /** Returns true when it takes over the press (to confirm before Claude Code exits). */
  holdClaudeExit(key: ExitKey): boolean;
}

/** Cmd+F on its own: the terminal's find shortcut, shared with the find bar's own key handling. */
export function isFindShortcut(
  e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
): boolean {
  return (
    (e.key === "f" || e.key === "F") &&
    e.metaKey &&
    !e.ctrlKey &&
    !e.altKey &&
    !e.shiftKey
  );
}

/** Ctrl+V on its own: Claude Code pastes the clipboard image on it (Cmd+V sends an empty paste instead). */
export function isImagePasteKey(
  e: Pick<
    KeyboardEvent,
    "type" | "key" | "repeat" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
  >,
): boolean {
  return (
    e.type === "keydown" &&
    !e.repeat &&
    (e.key === "v" || e.key === "V") &&
    e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !e.shiftKey
  );
}

/** Custom xterm keydown policy: returns false to intercept (skip xterm's default), true to pass through. */
export function handleTerminalKey(
  e: KeyboardEvent,
  deps: TerminalKeyDeps,
): boolean {
  if (e.type !== "keydown") return true;
  if (e.isComposing || e.keyCode === 229) return true;
  if (isFindShortcut(e)) {
    e.preventDefault();
    deps.toggleFind();
    return false;
  }
  if (
    (e.key === "c" || e.key === "C") &&
    e.metaKey &&
    !e.ctrlKey &&
    !e.altKey &&
    !e.shiftKey
  ) {
    const selection = deps.getSelection();
    if (shouldOpenClipboardEditModal(deps.clipboardEditEnabled, selection)) {
      e.preventDefault();
      deps.openClipboardEdit(selection);
      return false;
    }
    return true;
  }
  const exitKey = exitKeyOf(e);
  if (exitKey !== null && deps.holdClaudeExit(exitKey)) {
    e.preventDefault();
    return false;
  }
  if (
    e.key === "Enter" &&
    e.shiftKey &&
    !e.altKey &&
    !e.ctrlKey &&
    !e.metaKey
  ) {
    deps.input("\x1b\r");
    return false;
  }
  if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    if (e.key === "ArrowRight") {
      deps.input("\x05");
      return false;
    }
    if (e.key === "ArrowLeft") {
      deps.input("\x01");
      return false;
    }
  }
  return true;
}
