// @vitest-environment jsdom

import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ClipboardEditModal } from "./ClipboardEditModal.js";

const share = vi.hoisted(() => ({
  canShareText: vi.fn(() => true),
  shareText: vi.fn(async () => undefined),
}));
vi.mock("../lib/share-text.js", () => share);

// The editor is now CodeMirror; text/indent/search behavior is the pure specs
// (clipboard-edit-indent.test.ts, clipboard-edit-modal.test.ts, editor-search.test.ts). This suite
// covers the React shell only.

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  localStorage.clear();
  writeText.mockReset();
  share.canShareText.mockReturnValue(true);
  share.shareText.mockClear();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
});

afterEach(cleanup);

function renderModal(
  overrides: Partial<{
    enabled: boolean;
    text: string;
    joinedText: string | null;
  }> = {},
) {
  const onClose = vi.fn();
  const onSetEnabled = vi.fn();
  const utils = render(
    <ClipboardEditModal
      text={overrides.text ?? "claude \\\n  --flag"}
      joinedText={overrides.joinedText ?? null}
      enabled={overrides.enabled ?? true}
      onSetEnabled={onSetEnabled}
      onClose={onClose}
    />,
  );
  return { onClose, onSetEnabled, ...utils };
}

describe("ClipboardEditModal", () => {
  it("shows the title and the inline description", () => {
    renderModal();
    expect(screen.getByText("クリップボード編集")).toBeTruthy();
    expect(screen.getByText(/折り返された1行コマンド/)).toBeTruthy();
  });

  it("mounts the CodeMirror editor so Ctrl+F find works like the Memo editor", () => {
    const { container } = renderModal();
    expect(container.querySelector(".clip-edit-cm .cm-editor")).toBeTruthy();
  });

  it("closes without touching the clipboard when the close button is pressed", () => {
    const { onClose } = renderModal();
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(writeText).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("closes when the backdrop is clicked", () => {
    const { onClose, container } = renderModal();
    fireEvent.click(
      container.querySelector(".clip-edit-backdrop") as HTMLElement,
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("dismisses on Escape without writing to the clipboard", () => {
    const { onClose } = renderModal();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
  });

  it("stays open when Escape was already consumed by the editor (closing the search panel)", () => {
    const { onClose } = renderModal();
    const dialog = screen.getByRole("dialog");
    const escapeEvent = createEvent.keyDown(dialog, { key: "Escape" });
    escapeEvent.preventDefault();
    fireEvent(dialog, escapeEvent);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("turns the setting off when 'don't show again' is checked", () => {
    const { onSetEnabled } = renderModal({ enabled: true });
    const box = screen.getByRole("checkbox") as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(onSetEnabled).toHaveBeenCalledWith(false);
  });

  it("persists the tab indent unit across opens", () => {
    const { unmount } = renderModal({ text: "a\nb" });
    fireEvent.click(screen.getByRole("radio", { name: "タブ" }));
    unmount();
    renderModal({ text: "a" });
    expect(
      (screen.getByRole("radio", { name: "タブ" }) as HTMLInputElement).checked,
    ).toBe(true);
  });

  it("persists the chosen space width across opens", () => {
    const { unmount } = renderModal({ text: "a" });
    fireEvent.change(screen.getByRole("combobox", { name: "幅" }), {
      target: { value: "4" },
    });
    unmount();
    renderModal({ text: "a" });
    expect(
      (screen.getByRole("combobox", { name: "幅" }) as HTMLSelectElement).value,
    ).toBe("4");
  });

  it("shares the edited text, anchored to the Share button", () => {
    const { container } = renderModal({ text: "echo \\\n  hi" });
    const view = EditorView.findFromDOM(
      container.querySelector(".cm-editor") as HTMLElement,
    );
    if (view === null) throw new Error("editor not mounted");
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: "echo hi" },
    });
    const button = screen.getByRole("button", { name: "共有" });
    fireEvent.click(button);
    expect(share.shareText).toHaveBeenCalledWith(
      "echo hi",
      button.getBoundingClientRect(),
    );
  });

  it("hides the Share button where the share sheet is unavailable", () => {
    share.canShareText.mockReturnValue(false);
    renderModal();
    expect(screen.queryByRole("button", { name: "共有" })).toBeNull();
  });

  it("offers no join when nothing was wrapped", () => {
    renderModal();
    expect(
      screen.queryByRole("button", { name: "折り返しをつなぐ" }),
    ).toBeNull();
  });

  it("swaps the text for the joined one and back", () => {
    const { container } = renderModal({
      text: "  gh api repos/acme/\n  app/pulls",
      joinedText: "  gh api repos/acme/app/pulls",
    });
    const view = EditorView.findFromDOM(
      container.querySelector(".cm-editor") as HTMLElement,
    );
    if (view === null) throw new Error("editor not mounted");
    fireEvent.click(screen.getByRole("button", { name: "折り返しをつなぐ" }));
    expect(view.state.doc.toString()).toBe("  gh api repos/acme/app/pulls");
    fireEvent.click(screen.getByRole("button", { name: "つなぐ前に戻す" }));
    expect(view.state.doc.toString()).toBe("  gh api repos/acme/\n  app/pulls");
  });

  it("keeps the join button in step with the text after Cmd+Z", () => {
    const { container } = renderModal({
      text: "  gh api repos/acme/\n  app/pulls",
      joinedText: "  gh api repos/acme/app/pulls",
    });
    const view = EditorView.findFromDOM(
      container.querySelector(".cm-editor") as HTMLElement,
    );
    if (view === null) throw new Error("editor not mounted");
    fireEvent.click(screen.getByRole("button", { name: "折り返しをつなぐ" }));
    act(() => {
      undo(view);
    });
    expect(view.state.doc.toString()).toBe("  gh api repos/acme/\n  app/pulls");
    fireEvent.click(screen.getByRole("button", { name: "折り返しをつなぐ" }));
    expect(view.state.doc.toString()).toBe("  gh api repos/acme/app/pulls");
  });

  it("offers no join when joining changes only the padding at row ends", () => {
    renderModal({ text: "echo hi   ", joinedText: "echo hi" });
    expect(
      screen.queryByRole("button", { name: "折り返しをつなぐ" }),
    ).toBeNull();
  });
});
