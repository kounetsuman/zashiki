import type { SearchAddon } from "@xterm/addon-search";
import type { Terminal } from "@xterm/xterm";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ClipboardApi } from "../api/clipboard.js";
import type { CockpitTerminalsApi } from "../api/cockpit-terminals.js";
import {
  CLAUDE_EXIT_REPLAY_GAP_MS,
  type ExitKey,
} from "../lib/claude-exit-guard.js";
import { reachesFirstItem, shownItems } from "../lib/conversation-window.js";
import type { OpeningListener } from "../lib/terminal-open-log.js";
import { ClipboardEditModal } from "./ClipboardEditModal.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { HistoryView } from "./HistoryView.js";
import { PastePreviewPopover } from "./PastePreviewPopover.js";
import { PastScreenIndicator } from "./PastScreenIndicator.js";
import { SwitchLoadIndicator } from "./SwitchLoadIndicator.js";
import {
  TERMINAL_MENU_ITEM_COUNT,
  TerminalContextMenu,
  type TerminalMenuTarget,
} from "./TerminalContextMenu.js";
import { TerminalFindBar } from "./TerminalFindBar.js";
import { DEFAULT_TERMINAL_FONT_SIZE } from "./terminal-font-size.js";
import { useConversationHistory } from "./useConversationHistory.js";
import { usePastePreview } from "./usePastePreview.js";
import { usePastScreen } from "./usePastScreen.js";
import { useSwitchPreview } from "./useSwitchPreview.js";
import { useTerminalFind } from "./useTerminalFind.js";
import { useXtermTerminal } from "./useXtermTerminal.js";
import { clampMenuPos } from "./views.js";
import {
  DEFAULT_XTERM_RENDERER,
  type XtermRenderer,
} from "./xterm-renderer.js";

export interface TerminalViewSession {
  start(cols: number, rows: number): void;
  input(data: string): void;
  resize(cols: number, rows: number): void;
  notifyWritten(chars: number): void;
  onData(fn: (data: string) => void): () => void;
  /** Told of each opening of a terminal, to log it (omitted: none is). */
  onOpening?(listener: OpeningListener): () => void;
}

/**
 * xterm.js terminal view.
 *
 * - Scrolling natively traverses the scrollback owned by xterm (the wheel is
 *   unaffected by mouseEventsRequireAlt). Scrolling inside a TUI (alternate screen)
 *   is handled by the TUI itself.
 * - Selection uses ordinary drag without modifiers (mouseEventsRequireAlt; even during
 *   mouse tracking, native selection kicks in when Alt is not held) + auto-copy on selection.
 *   Alt-drag performs TUI mouse operations. Right-click selects a word and opens a copy/share menu
 *   for the selection. Cmd+click copies inline code whole; Cmd+Shift+click copies where a link points.
 * - The session's lifetime is managed by the caller (on unmount, only xterm is disposed).
 *
 * The xterm lifecycle lives in useXtermTerminal, the in-session find in useTerminalFind, and the
 * keydown policy in handleTerminalKey (all covered by unit tests).
 */
function selectionWithin(el: HTMLElement): string {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0) return "";
  const within = el.contains(selection.getRangeAt(0).commonAncestorContainer);
  return within ? selection.toString() : "";
}

export function TerminalView({
  session,
  focusNonce = 0,
  resizeNonce = 0,
  fontSize = DEFAULT_TERMINAL_FONT_SIZE,
  renderer = DEFAULT_XTERM_RENDERER,
  clipboardEditEnabled = true,
  onSetClipboardEditEnabled,
  claudeTerminalId = null,
  cockpitTerminalId = null,
  clipboardApi,
  onSlowLoad,
  active = true,
  historyApi,
  onTextCopied,
}: {
  session: TerminalViewSession;
  /**
   * Terminal font size in px. Owned by the app (persisted in localStorage) and applied live:
   * changing it updates the running xterm instance and re-fits so cols/rows track the new cell size.
   */
  fontSize?: number;
  /** xterm renderer, switched live from the Settings Developer mode without rebuilding the terminal. */
  renderer?: XtermRenderer;
  /**
   * Request counter for focusing the terminal. Each time it increments, calls term.focus
   * (not on initial mount or when unchanged). app-store advances it when a new session is created.
   */
  focusNonce?: number;
  /**
   * Request counter for re-asserting on window/tab switches. Each time it increments,
   * force-resends a resize at the current view's actual size (unlike applySize's no-op
   * suppression, it sends even when the size is unchanged).
   * A window switch only does select-window and does not resize the pty, and when the
   * `window-size latest` shared window is taken over by another window/client, the RO does not
   * fire because pixels are unchanged, so we reclaim it here.
   */
  resizeNonce?: number;
  /** Whether a multi-line Cmd+C opens the clipboard-edit modal. */
  clipboardEditEnabled?: boolean;
  onSetClipboardEditEnabled?(enabled: boolean): void;
  /**
   * The Cockpit Terminal whose Claude Session a double Ctrl+C / Ctrl+D would exit, null when none
   * runs. A pending confirmation belongs to it and is dropped once this changes.
   */
  claudeTerminalId?: string | null;
  /**
   * The Cockpit Terminal shown. Each remembers where it was scrolled back to in its history, and is
   * brought back there when switched back to.
   */
  cockpitTerminalId?: string | null;
  /** Reads the image a Ctrl+V or Cmd+V pastes, to preview it from its placeholder (omitted: images get none). */
  clipboardApi?: ClipboardApi;
  /** The Cockpit Terminal switched to whose live screen is taking longer than a moment, or null. */
  onSlowLoad?(cockpitTerminalId: string | null): void;
  /** Shown to the viewer: not while no terminal is selected or the selected one is popped out. */
  active?: boolean;
  /**
   * Reads the earlier conversation of its Claude Session, offered at the top of the terminal when there
   * is any (omitted: none is).
   */
  historyApi?: Pick<CockpitTerminalsApi, "history">;
  /** Cmd+click put inline code on the clipboard, or Cmd+Shift+click where a link points. */
  onTextCopied?(): void;
}) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stackRef = useRef<HTMLDivElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const [clipEdit, setClipEdit] = useState<{
    open: boolean;
    text: string;
    joined: string | null;
  }>({ open: false, text: "", joined: null });

  const find = useTerminalFind(termRef, searchRef);
  const pastePreview = usePastePreview({
    cockpitTerminalId,
    claudeTerminalId,
    clipboardApi,
  });

  const pastScreen = usePastScreen();
  const switchPreview = useSwitchPreview({
    termRef,
    previewRef,
    stackRef,
    fontSize,
    renderer,
    onSlowLoad,
  });
  const liveTerminalShown = switchPreview.wait === null && !switchPreview.shown;
  const history = useConversationHistory(
    historyApi,
    cockpitTerminalId,
    termRef,
  );
  const historyItems = useMemo(
    () =>
      history.conversation === null ? [] : shownItems(history.conversation),
    [history.conversation],
  );

  const { lookForOlder, forget } = history;
  const topInView = active && liveTerminalShown && pastScreen.topInView;
  const scrolledToTop = topInView && pastScreen.past;
  useEffect(() => {
    if (scrolledToTop) lookForOlder();
  }, [scrolledToTop, lookForOlder]);
  useEffect(() => {
    if (!topInView && !history.shown) forget();
  }, [topInView, history.shown, forget]);

  const [contextMenu, setContextMenu] = useState<TerminalMenuTarget | null>(
    null,
  );
  const conversationMenuOpenerRef = useRef<HTMLElement | null>(null);
  const closeContextMenu = useCallback((): void => {
    setContextMenu(null);
    const conversation = conversationMenuOpenerRef.current;
    conversationMenuOpenerRef.current = null;
    if (conversation?.isConnected) conversation.focus();
    else termRef.current?.focus();
  }, []);

  const openClipboardEdit = useCallback(
    (text: string, joined: string | null): void => {
      setClipEdit({ open: true, text, joined });
    },
    [],
  );

  const [pendingExit, setPendingExit] = useState<{
    key: ExitKey;
    claudeTerminalId: string;
  } | null>(null);
  const replayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const requestExitConfirm = useCallback(
    (key: ExitKey, target: string): void =>
      setPendingExit({ key, claudeTerminalId: target }),
    [],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: leaving the terminal is what drops its pending exit.
  useEffect(
    () => () => {
      setPendingExit(null);
      if (replayTimerRef.current !== null) clearTimeout(replayTimerRef.current);
      replayTimerRef.current = null;
    },
    [claudeTerminalId],
  );

  const closeExitConfirm = (): void => {
    setPendingExit(null);
    termRef.current?.focus();
  };

  const confirmExit = (key: ExitKey): void => {
    closeExitConfirm();
    session.input(key);
    replayTimerRef.current = setTimeout(() => {
      replayTimerRef.current = null;
      session.input(key);
    }, CLAUDE_EXIT_REPLAY_GAP_MS);
  };

  const exitConfirm =
    pendingExit !== null && pendingExit.claudeTerminalId === claudeTerminalId
      ? pendingExit
      : null;

  const { selectionToCopy } = useXtermTerminal({
    session,
    containerRef,
    termRef,
    searchRef,
    fontSize,
    renderer,
    focusNonce,
    resizeNonce,
    clipboardEditEnabled,
    claudeTerminalId,
    cockpitTerminalId,
    toggleFind: find.toggleFind,
    openClipboardEdit,
    confirmClaudeExit: requestExitConfirm,
    resetFind: find.reset,
    setFindResults: find.setResults,
    pastePreview: pastePreview.wiring,
    switchPreview: switchPreview.wiring,
    pastScreen: pastScreen.wiring,
    active,
    onScrollPastTop: liveTerminalShown ? lookForOlder : undefined,
    onTextCopied,
  });

  return (
    <>
      {find.open && (
        <TerminalFindBar
          query={find.query}
          results={find.results}
          onQueryChange={find.onQueryChange}
          onNext={() => find.runSearch(find.query, "next")}
          onPrevious={() => find.runSearch(find.query, "previous")}
          onClose={find.closeFind}
        />
      )}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: right-click menu only; Cmd+C copies from the keyboard */}
      <div
        ref={stackRef}
        className="terminal-stack"
        onContextMenu={(e) => {
          e.preventDefault();
          const conversation =
            e.target instanceof Element
              ? (e.target
                  .closest(".conversation-history")
                  ?.querySelector<HTMLElement>(
                    ".conversation-history-scroll",
                  ) ?? null)
              : null;
          const text =
            conversation !== null
              ? selectionWithin(conversation)
              : selectionToCopy();
          if (text.trim() === "") return;
          const { x, y } = clampMenuPos(
            e.clientX,
            e.clientY,
            TERMINAL_MENU_ITEM_COUNT,
          );
          conversationMenuOpenerRef.current = conversation;
          setContextMenu({ text, x, y });
        }}
      >
        <div ref={containerRef} className="terminal-view" />
        <div
          ref={previewRef}
          className="terminal-preview"
          data-shown={switchPreview.shown}
          aria-hidden="true"
        />
        <PastScreenIndicator
          past={
            switchPreview.wait === null &&
            (switchPreview.shown ? switchPreview.past : pastScreen.past)
          }
          fadedEdges={{
            top: liveTerminalShown && pastScreen.historyAbove,
            bottom: liveTerminalShown && pastScreen.past,
          }}
          onJumpToLatest={() => {
            pastScreen.jumpToLatest();
            switchPreview.handOver();
          }}
          onWheel={pastScreen.scrollByWheel}
        />
        {history.conversation !== null && !history.shown && topInView && (
          <div className="earlier-conversation">
            <button
              type="button"
              className="earlier-conversation-open"
              onClick={history.open}
              onWheel={(e) => pastScreen.scrollByWheel(e.nativeEvent)}
            >
              <span aria-hidden="true">↑</span> {t("terminal.history.open")}
            </button>
          </div>
        )}
        {history.conversation !== null && history.shown && (
          <HistoryView
            items={historyItems}
            reachesFirst={reachesFirstItem(history.conversation)}
            loadingOlder={history.loadingOlder}
            onLoadOlder={history.loadOlder}
            onClose={history.close}
          />
        )}
        <SwitchLoadIndicator
          wait={switchPreview.wait}
          onShownChange={switchPreview.noteWaitShown}
        />
      </div>
      {pastePreview.preview !== null && (
        <PastePreviewPopover
          key={pastePreview.preview.placeholder.text}
          preview={pastePreview.preview}
          onPointerEnter={pastePreview.keepOpen}
          onPointerLeave={pastePreview.scheduleClose}
        />
      )}
      {contextMenu !== null && (
        <TerminalContextMenu menu={contextMenu} closeMenu={closeContextMenu} />
      )}
      {clipEdit.open && (
        <ClipboardEditModal
          text={clipEdit.text}
          joinedText={clipEdit.joined}
          enabled={clipboardEditEnabled}
          onSetEnabled={(v) => onSetClipboardEditEnabled?.(v)}
          onClose={() => {
            setClipEdit({ open: false, text: "", joined: null });
            termRef.current?.focus();
          }}
        />
      )}
      {exitConfirm !== null && (
        <ConfirmDialog
          title={t("terminal.exitClaudeConfirm.title")}
          message={t(
            exitConfirm.key === "\x03"
              ? "terminal.exitClaudeConfirm.messageCtrlC"
              : "terminal.exitClaudeConfirm.messageCtrlD",
          )}
          confirmLabel={t("terminal.exitClaudeConfirm.confirm")}
          onConfirm={() => confirmExit(exitConfirm.key)}
          onCancel={closeExitConfirm}
        />
      )}
    </>
  );
}
