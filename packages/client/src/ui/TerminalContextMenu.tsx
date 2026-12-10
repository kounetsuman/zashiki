import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { canShareText, shareText } from "../lib/share-text.js";

export interface TerminalMenuTarget {
  /** The selection the menu acts on, read when it opened. */
  text: string;
  x: number;
  y: number;
}

export interface TerminalContextMenuProps {
  menu: TerminalMenuTarget;
  closeMenu(): void;
}

/** The number of items the menu can show; feeds the position clamp. */
export const TERMINAL_MENU_ITEM_COUNT = 2;

/** Right-click menu for a terminal selection: copy it, or share it through the macOS share sheet. */
export function TerminalContextMenu({
  menu,
  closeMenu,
}: TerminalContextMenuProps) {
  const { t } = useTranslation();
  const firstItemRef = useRef<HTMLButtonElement | null>(null);

  // Keys typed while it is open must not reach the terminal, which would send Escape to the program.
  useEffect(() => {
    firstItemRef.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      closeMenu();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [closeMenu]);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: overlay solely for capturing clicks (Escape is handled by the window keydown)
    // biome-ignore lint/a11y/noStaticElementInteractions: outside-click catcher, not an interactive widget
    <div
      className="session-context-backdrop"
      onClick={closeMenu}
      onContextMenu={(e) => {
        e.preventDefault();
        closeMenu();
      }}
    >
      <div
        className="session-context-menu"
        role="menu"
        style={{ top: menu.y, left: menu.x }}
      >
        <button
          ref={firstItemRef}
          type="button"
          role="menuitem"
          className="session-context-item"
          onClick={() => {
            void navigator.clipboard
              ?.writeText(menu.text)
              .catch(() => undefined);
            closeMenu();
          }}
        >
          {t("terminal.contextMenu.copy")}
        </button>
        {canShareText() && (
          <button
            type="button"
            role="menuitem"
            className="session-context-item"
            onClick={(e) => {
              void shareText(
                menu.text,
                e.currentTarget.getBoundingClientRect(),
              );
              closeMenu();
            }}
          >
            {t("terminal.contextMenu.share")}
          </button>
        )}
      </div>
    </div>
  );
}
