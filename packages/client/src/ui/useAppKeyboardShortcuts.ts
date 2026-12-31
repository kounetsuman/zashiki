import type { CockpitTerminalInfo } from "@zashiki/shared";
import { useEffect } from "react";
import { VIEW_DEFS, type ViewId } from "./views.js";

export interface AppKeyboardShortcuts {
  cockpitTerminals: readonly CockpitTerminalInfo[];
  orgs: readonly string[];
  activeSess: string | null;
  activeKey: string | null;
  handleSelectView(id: ViewId): void;
  /** Cmd+B — open/close the left area. */
  toggleLeftArea(): void;
  toggleHelp(): void;
  toggleSettings(): void;
  newSession(org: string): void;
  duplicateSession(cockpitTerminalId: string): void;
  closeTabByKey(key: string): void;
  /** Cmd+P — open the quick-open file palette. */
  openQuickOpen(): void;
  /** Cmd+K — open the search of the open sessions' Timelines. */
  openSessionSearch(): void;
  /** Cmd+O — open the native file picker. */
  openFile(): void;
}

/**
 * Wires the global keyboard shortcuts. The view switches use Ctrl+Alt+<key> and the actions use
 * meta keys (Cmd+B/R/N/W, Cmd+P quick-open, Cmd+K Timeline search, Cmd+O native open), so they do not collide with each other
 * or with the view-local Ctrl-N/X. Meta keys pass through to the browser even while the terminal is
 * focused, so the actions work there; the Ctrl+Alt switches pass through only while a text
 * input/terminal is not being typed in.
 */
export function useAppKeyboardShortcuts({
  cockpitTerminals,
  orgs,
  activeSess,
  activeKey,
  handleSelectView,
  toggleLeftArea,
  toggleHelp,
  toggleSettings,
  newSession,
  duplicateSession,
  closeTabByKey,
  openQuickOpen,
  openSessionSearch,
  openFile,
}: AppKeyboardShortcuts): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!e.ctrlKey || !e.altKey || e.metaKey) return;
      if (document.activeElement instanceof HTMLInputElement) return;
      if (e.key.toLowerCase() === "h") {
        e.preventDefault();
        toggleHelp();
        return;
      }
      if (e.key.toLowerCase() === "s") {
        e.preventDefault();
        toggleSettings();
        return;
      }
      const def = VIEW_DEFS.find((d) => d.shortcutKey === e.key.toLowerCase());
      if (def === undefined) return;
      e.preventDefault();
      handleSelectView(def.id);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSelectView, toggleHelp, toggleSettings]);

  useEffect(() => {
    const onContextMenu = (e: MouseEvent): void => e.preventDefault();
    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== "b" || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) {
        return;
      }
      e.preventDefault();
      toggleLeftArea();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleLeftArea]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== "r" || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) {
        return;
      }
      e.preventDefault();
      if (activeSess !== null) duplicateSession(activeSess);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeSess, duplicateSession]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== "n" || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) {
        return;
      }
      const org =
        cockpitTerminals.find((s) => s.cockpitTerminalId === activeSess)?.org ??
        orgs[0];
      if (org === undefined) return;
      e.preventDefault();
      newSession(org);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [cockpitTerminals, orgs, activeSess, newSession]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== "w" || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) {
        return;
      }
      if (activeKey === null) return;
      e.preventDefault();
      closeTabByKey(activeKey);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeKey, closeTabByKey]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== "p" || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) {
        return;
      }
      e.preventDefault();
      openQuickOpen();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openQuickOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== "k" || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) {
        return;
      }
      e.preventDefault();
      openSessionSearch();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openSessionSearch]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== "o" || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) {
        return;
      }
      e.preventDefault();
      openFile();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openFile]);
}
