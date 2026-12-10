// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UpdateOverlay } from "./UpdateOverlay.js";

afterEach(cleanup);

/** Stands in for whatever had focus when Update was pressed (a terminal, the Memo editor). */
function focusedInput(): HTMLInputElement {
  const input = document.createElement("input");
  document.body.append(input);
  input.focus();
  return input;
}

function pressKey(on: HTMLElement, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  on.dispatchEvent(event);
  return event;
}

describe("UpdateOverlay", () => {
  it("says the app is preparing the update and will reopen on the new version", () => {
    render(<UpdateOverlay />);

    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-busy")).toBe("true");
    expect(dialog.textContent).toContain("アップデートの準備をしています");
    expect(dialog.textContent).toContain("新しい版で開き直します");
  });

  it("takes focus off the terminal so typing goes nowhere", () => {
    const input = focusedInput();
    const { container } = render(<UpdateOverlay />);

    expect(document.activeElement).toBe(
      container.querySelector(".update-overlay"),
    );
    expect(document.activeElement).not.toBe(input);
  });

  it("keeps keystrokes and the app's window-level shortcuts from acting", () => {
    const shortcut = vi.fn();
    window.addEventListener("keydown", shortcut);
    const input = focusedInput();
    render(<UpdateOverlay />);

    const typed = pressKey(input, { key: "a" });
    const cmdT = pressKey(input, { key: "t", metaKey: true });

    expect(shortcut).not.toHaveBeenCalled();
    expect(typed.defaultPrevented).toBe(true);
    expect(cmdT.defaultPrevented).toBe(true);
    window.removeEventListener("keydown", shortcut);
  });

  it("gives focus back and stops shielding when the update ends without closing the app", () => {
    const shortcut = vi.fn();
    window.addEventListener("keydown", shortcut);
    const input = focusedInput();
    const { unmount } = render(<UpdateOverlay />);

    unmount();

    expect(document.activeElement).toBe(input);
    pressKey(input, { key: "t", metaKey: true });
    expect(shortcut).toHaveBeenCalledOnce();
    window.removeEventListener("keydown", shortcut);
  });
});
