import { isTauri } from "@tauri-apps/api/core";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import type { WebglAddon } from "@xterm/addon-webgl";
import { type ILink, Terminal } from "@xterm/xterm";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { BlankTerminalWatch, isBlank } from "../lib/blank-terminal.js";
import { openInBrowser } from "../lib/browser-links.js";
import {
  createClaudeExitGuard,
  type ExitKey,
} from "../lib/claude-exit-guard.js";
import { clientLog } from "../lib/client-log.js";
import { stripFocusReports } from "../lib/focus-report.js";
import {
  attachImeInputLog,
  isImeInputLogEnabled,
  readLocalStorage,
} from "../lib/ime-input-log.js";
import {
  dropCompositionEndWithoutStart,
  emptyTextareaAfterSend,
} from "../lib/ime-leftover.js";
import { OutputStallWatch } from "../lib/output-stall.js";
import { wheelsPastTop } from "../lib/past-screen.js";
import { codeSpanLinksOn } from "../lib/terminal-code-span.js";
import {
  isValidSize,
  shouldSendResize,
  type TerminalSize,
} from "../lib/terminal-fit.js";
import { unparsedWrites } from "../lib/terminal-flush.js";
import { joinedSelectionOf } from "../lib/terminal-hard-wrap.js";
import {
  copyTextOfSelection,
  terminalLinkHandler,
  trackLinkTargets,
} from "../lib/terminal-links.js";
import {
  type OpeningCause,
  TerminalOpenLog,
} from "../lib/terminal-open-log.js";
import { createReplayWriter, RESTORE_START } from "../lib/terminal-replay.js";
import { stripTerminalReplies } from "../lib/terminal-reply.js";
import {
  findPlace,
  type HistoryPlace,
  reachesLine,
  rememberedPlace,
  SCROLL_RESTORE_WINDOW_MS,
} from "../lib/terminal-scroll-memory.js";
import { clearsScrollback } from "../lib/terminal-scrollback-clear.js";
import type { SearchResults } from "../lib/terminal-search.js";
import { wheelDeltaToLines } from "../lib/terminal-wheel.js";
import { TypingEchoLog } from "../lib/typing-echo-log.js";
import type { TerminalViewSession } from "./TerminalView.js";
import { handleTerminalKey } from "./terminal-key-handler.js";
import { buildTerminalOptions } from "./terminal-options.js";
import type { PastePreviewWiring } from "./usePastePreview.js";
import type { PastScreenWiring } from "./usePastScreen.js";
import type { SwitchPreviewWiring } from "./useSwitchPreview.js";
import type { XtermRenderer } from "./xterm-renderer.js";
import { loadWebglRenderer } from "./xterm-webgl.js";

const COPY_DEBOUNCE_MS = 200;
/** How long after a replay ends to wait for the server's redraw of the current screen. */
const REDRAW_SETTLE_MS = 150;
/** How long xterm gets to draw again after a replay; it draws nothing while the window is out of view. */
const DRAW_AGAIN_MS = 500;

/** Scroll without the smooth scroll, which would still be under way as the next output arrives. */
export function scrollInstantly(term: Terminal, scroll: () => void): void {
  const smoothScrollDuration = term.options.smoothScrollDuration;
  term.options.smoothScrollDuration = 0;
  scroll();
  term.options.smoothScrollDuration = smoothScrollDuration;
}

export interface XtermTerminalDeps {
  session: TerminalViewSession;
  containerRef: RefObject<HTMLDivElement | null>;
  termRef: RefObject<Terminal | null>;
  searchRef: RefObject<SearchAddon | null>;
  fontSize: number;
  renderer: XtermRenderer;
  focusNonce: number;
  resizeNonce: number;
  clipboardEditEnabled: boolean;
  /** The Cockpit Terminal whose Claude Session a double Ctrl+C / Ctrl+D would exit, null when none runs. */
  claudeTerminalId: string | null;
  /** The Cockpit Terminal shown, whose scroll position is remembered when switching away from it. */
  cockpitTerminalId: string | null;
  toggleFind(): void;
  /** `joined` is the selection with Claude Code's wraps joined back, null when there are none. */
  openClipboardEdit(text: string, joined: string | null): void;
  confirmClaudeExit(key: ExitKey, claudeTerminalId: string): void;
  resetFind(): void;
  setFindResults(results: SearchResults): void;
  pastePreview: PastePreviewWiring;
  switchPreview: SwitchPreviewWiring;
  pastScreen: PastScreenWiring;
  /** Shown to the viewer: not while no terminal is selected or the selected one is popped out. */
  active: boolean;
  /** The wheel turned up with the whole history already in view: the reader wants what came before it. */
  onScrollPastTop?(): void;
  /** A click put text on the clipboard: inline code, or where a link points. */
  onTextCopied?(): void;
}

/**
 * Owns the xterm.js instance lifecycle: construction, measured start/resize, data wiring, and disposal.
 * The session's lifetime is the caller's; on unmount only xterm is disposed. Font size and the
 * clipboard flag are read from refs so a live change updates the running instance without a rebuild.
 */
export function useXtermTerminal({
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
  toggleFind,
  openClipboardEdit,
  confirmClaudeExit,
  resetFind,
  setFindResults,
  pastePreview,
  switchPreview,
  pastScreen,
  active,
  onScrollPastTop,
  onTextCopied,
}: XtermTerminalDeps): {
  /** The selection as a copy writes it (a URL wrapped across rows comes out whole); empty when none. */
  selectionToCopy(): string;
} {
  const activeRef = useRef(active);
  activeRef.current = active;
  const reassertSizeRef = useRef<() => void>(() => undefined);
  const activateRef = useRef<() => void>(() => undefined);
  const onScrollPastTopRef = useRef(onScrollPastTop);
  const onTextCopiedRef = useRef(onTextCopied);
  onTextCopiedRef.current = onTextCopied;
  onScrollPastTopRef.current = onScrollPastTop;
  const selectionToCopyRef = useRef<() => string>(() => "");
  const fontSizeRef = useRef(fontSize);
  fontSizeRef.current = fontSize;
  const rendererRef = useRef(renderer);
  rendererRef.current = renderer;
  const webglAddonRef = useRef<WebglAddon | null>(null);
  const clipboardEditEnabledRef = useRef(clipboardEditEnabled);
  clipboardEditEnabledRef.current = clipboardEditEnabled;
  const claudeTerminalIdRef = useRef(claudeTerminalId);
  claudeTerminalIdRef.current = claudeTerminalId;
  const scrolledBackPlacesRef = useRef(new Map<string, HistoryPlace>());
  const restoreRef = useRef<{
    cockpitTerminalId: string;
    place: HistoryPlace;
    /** Where the place was found in the history replayed at another width than it was left at. */
    found: { cols: number; line: number } | null;
    since: number;
    replaying: boolean;
    scrolledBack: boolean;
  } | null>(null);
  const shownCockpitTerminalId = useRef(cockpitTerminalId);
  /** Whose history the shared xterm holds: the one shown when its replay was written. */
  const replayedCockpitTerminalId = useRef<string | null>(null);
  /** Replays received but not yet written to their end: the shared xterm is about to hold another history. */
  const replaysInFlight = useRef(0);
  const openLogRef = useRef<TerminalOpenLog | null>(null);
  const typingLogRef = useRef<TypingEchoLog | null>(null);

  // Under WKWebView the DOM renderer intermittently drops the first paint on attach (rows exist but
  // stay empty while the buffer holds the content, and a later resize does not reliably repaint); the
  // WebGL renderer paints to a canvas and avoids that race.
  const enableWebgl = useCallback((term: Terminal): void => {
    if (webglAddonRef.current) return;
    webglAddonRef.current = loadWebglRenderer(term, () => {
      webglAddonRef.current = null;
    });
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    // A session switch rebuilds the terminal (previous scrollback and decorations are gone), so start
    // from a closed find bar rather than one pointing at a stale buffer.
    resetFind();

    const term = new Terminal(buildTerminalOptions(fontSizeRef.current));
    termRef.current = term;
    const copyClicked = (text: string): void => {
      // A Shift+click extends the selection, whose own copy would then overwrite this one.
      term.clearSelection();
      void navigator.clipboard?.writeText(text).then(
        () => onTextCopiedRef.current?.(),
        () => undefined,
      );
    };
    term.options.linkHandler = terminalLinkHandler(
      (uri) => void openInBrowser(uri),
      copyClicked,
    );
    let cmdHeld = false;
    // xterm applies a link's decorations only while it is the one under the pointer.
    let hoveredCodeLink: ILink | null = null;
    const showIfCmd = (link: ILink): void => {
      if (!link.decorations) return;
      link.decorations.underline = cmdHeld;
      link.decorations.pointerCursor = cmdHeld;
    };
    const setCmdHeld = (held: boolean): void => {
      if (held === cmdHeld) return;
      cmdHeld = held;
      if (hoveredCodeLink !== null) showIfCmd(hoveredCodeLink);
    };
    const trackCmd = (e: KeyboardEvent): void => setCmdHeld(e.metaKey);
    const releaseCmd = (): void => setCmdHeld(false);
    window.addEventListener("keydown", trackCmd, true);
    window.addEventListener("keyup", trackCmd, true);
    window.addEventListener("blur", releaseCmd);
    const linkTargets = trackLinkTargets(term);
    const selectionToCopy = (): string =>
      copyTextOfSelection(term, linkTargets);
    selectionToCopyRef.current = selectionToCopy;
    const fit = new FitAddon();
    term.loadAddon(fit);
    // Enable the Unicode 11 width table to correctly handle CJK (East Asian full-width = 2 cells).
    // Without it, full-width characters are placed at half-width, so Japanese overflows its cell
    // and appears to "float". Version "11" is only registered after the addon is loaded.
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";
    // In-session search (issue #35). onDidChangeResults only fires while decorations are enabled,
    // which the find bar always passes via buildSearchOptions.
    const search = new SearchAddon();
    term.loadAddon(search);
    searchRef.current = search;
    const offResults = search.onDidChangeResults(setFindResults);
    term.open(el);
    const openLog = new TerminalOpenLog(term, (entry) =>
      clientLog.report(entry),
    );
    const beginUnasked = (cause: OpeningCause, since: number): void => {
      const shown = shownCockpitTerminalId.current;
      if (shown === null || openLog.isMeasuring()) return;
      openLog.begin({
        opId: crypto.randomUUID(),
        cockpitTerminalId: shown,
        cause,
        since,
      });
    };
    const blankWatch = new BlankTerminalWatch({
      isBlank: () =>
        activeRef.current && !document.hidden
          ? isBlank(term.buffer.active)
          : null,
      found: (writtenChars) => {
        const shown = shownCockpitTerminalId.current;
        if (shown === null) return;
        clientLog.report({
          kind: "blank_terminal",
          cockpitTerminalId: shown,
          cols: term.cols,
          rows: term.rows,
          writtenChars,
          replaying: replaysInFlight.current > 0,
        });
      },
    });
    let unwrittenChars = 0;
    const stallWatch = new OutputStallWatch({
      isHidden: () => document.hidden,
      stalled: (waitedMs) => {
        const shown = shownCockpitTerminalId.current;
        if (shown === null) return;
        const xtermUnparsed = unparsedWrites(term);
        clientLog.report({
          kind: "output_not_written",
          cockpitTerminalId: shown,
          waitedMs,
          unwrittenChars,
          ...writeOutput.queue(),
          ...(xtermUnparsed === undefined ? {} : { xtermUnparsed }),
          replaying: replaysInFlight.current > 0,
        });
      },
    });
    const onVisibilityChange = (): void => {
      if (document.hidden) return;
      blankWatch.seen();
      stallWatch.seen();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    const offOpening = session.onOpening?.({
      begun: (opening) => {
        blankWatch.rebuilt();
        openLog.begin(opening);
      },
      ended: (outcome) => openLog.end(outcome),
    });
    openLogRef.current = openLog;
    const typingLog = new TypingEchoLog((entry) => clientLog.report(entry));
    typingLogRef.current = typingLog;

    if (rendererRef.current === "webgl") enableWebgl(term);
    const detachPastePreview = pastePreview.attach(term);
    // Registered after the paste preview's, so a colored paste placeholder keeps its preview.
    const codeSpanLinks = term.registerLinkProvider({
      provideLinks: (y, callback) => {
        const links = codeSpanLinksOn(term, y, copyClicked, cmdHeld);
        for (const link of links) {
          link.hover = () => {
            hoveredCodeLink = link;
            showIfCmd(link);
          };
          link.leave = () => {
            if (hoveredCodeLink === link) hoveredCodeLink = null;
          };
        }
        callback(links.length > 0 ? links : undefined);
      },
    });
    const detachPastScreen = pastScreen.attach(term, () => {
      restoreRef.current = null;
      if (replaysInFlight.current > 0) followLatest = true;
    });
    const imeInputRecorder =
      term.element && term.textarea
        ? attachImeInputLog(term.element, term.textarea, clientLog, () =>
            isImeInputLogEnabled(readLocalStorage()),
          )
        : null;
    const detachStrayCompositionEnd =
      term.element && term.textarea
        ? dropCompositionEndWithoutStart(term.element, term.textarea)
        : () => undefined;
    const textareaEmptier =
      term.element && term.textarea
        ? emptyTextareaAfterSend(term.element, term.textarea)
        : null;
    const sendInput = (data: string): void => {
      imeInputRecorder?.recordSent(data);
      textareaEmptier?.afterSend();
      session.input(data);
      switchPreview.input(data);
    };
    const sendTyped = (data: string): void => {
      if (switchPreview.blocksInput()) {
        textareaEmptier?.afterSend();
        return;
      }
      sendInput(data);
      const shown = shownCockpitTerminalId.current;
      if (shown !== null) typingLog.typed(shown);
    };

    // The actual render size, obtainable only once cell dimensions are settled. Right after
    // term.open they are unsettled and proposeDimensions() returns undefined, so this returns null (= not started yet).
    const measure = (): TerminalSize | null => {
      let dims: { cols: number; rows: number } | undefined;
      try {
        dims = fit.proposeDimensions();
      } catch {
        // Environments where dimensions cannot be obtained, e.g. jsdom
        dims = undefined;
      }
      if (!dims || !isValidSize(dims)) return null;
      return { cols: dims.cols, rows: dims.rows };
    };

    let started = false;
    let lastCols = 0;
    let lastRows = 0;

    // A replay is kept out of view, where xterm draws nothing, so it shows only once whole.
    let replayHidden = false;
    const hideReplay = (): void => {
      replayHidden = true;
      stopAwaitingDrawn();
      el.dataset.replaying = "";
      term.options.screenReaderMode = false;
    };
    const showReplayed = (): void => {
      if (!replayHidden) return;
      replayHidden = false;
      delete el.dataset.replaying;
      term.options.screenReaderMode = buildTerminalOptions().screenReaderMode;
      awaitDrawn();
    };
    let drawnAgain: { dispose(): void } | null = null;
    let drawnAgainTimer: ReturnType<typeof setTimeout> | null = null;
    const stopAwaitingDrawn = (): void => {
      drawnAgain?.dispose();
      drawnAgain = null;
      if (drawnAgainTimer !== null) clearTimeout(drawnAgainTimer);
      drawnAgainTimer = null;
    };
    const awaitDrawn = (): void => {
      stopAwaitingDrawn();
      if (typeof IntersectionObserver === "undefined") return;
      const drawn = (): void => {
        stopAwaitingDrawn();
        scrollAfterReplay();
        if (redraw === "drawing") settleRedraw();
      };
      drawnAgain = term.onRender(drawn);
      drawnAgainTimer = setTimeout(drawn, DRAW_AGAIN_MS);
    };
    /** The line to bring the view back to, or null while its history is not all there to find it in. */
    const restoreLine = (): number | null => {
      const restore = restoreRef.current;
      if (!restore) return null;
      if (restore.place.cols === term.cols) return restore.place.row;
      return restore.found?.cols === term.cols ? restore.found.line : null;
    };
    const forgetFoundLine = (): void => {
      const restore = restoreRef.current;
      if (restore?.found) restoreRef.current = { ...restore, found: null };
    };
    const findRestoreLine = (): number | null => {
      const restore = restoreRef.current;
      const known = restoreLine();
      if (!restore || known !== null) return known;
      const line = findPlace(term.buffer.active, restore.place);
      restoreRef.current = { ...restore, found: { cols: term.cols, line } };
      return line;
    };
    // Hidden, xterm's scrollbar can go by an earlier height of the history and leave the view off the
    // latest output. Scrolling a line has it read the height again.
    const scrollAfterReplay = (): void => {
      if (term.buffer.active.baseY === 0) return;
      const line = restoreRef.current?.scrolledBack ? findRestoreLine() : null;
      scrollInstantly(term, () => {
        term.scrollLines(-1);
        if (line !== null) term.scrollToLine(line);
        else term.scrollToBottom();
      });
    };

    // Unify start / resize on the measured actual size. If term.open runs at 80x24 while cells
    // are still unsettled, the owned PTY gets pinned to 80x24, causing Claude to flap on
    // re-render (endless footer repetition). So we don't start until an actual size is available.
    const applySize = (): void => {
      const size = measure();
      if (!size) return;
      if (!started) {
        started = true;
        lastCols = size.cols;
        lastRows = size.rows;
        term.resize(size.cols, size.rows);
        session.start(size.cols, size.rows);
        return;
      }
      // Don't touch xterm or the session unless fit changes the dimensions (suppresses the
      // spinning loop; since onRender fires every frame, the key is not firing a same-value resize).
      if (!shouldSendResize({ cols: lastCols, rows: lastRows }, size)) return;
      lastCols = size.cols;
      lastRows = size.rows;
      term.resize(size.cols, size.rows);
      session.resize(size.cols, size.rows);
    };

    // On window/tab switches (resizeNonce increment), force-resend a resize at the current view's
    // actual size. Unlike applySize, this does not go through the same-value suppression: even when
    // the shared window is taken by another window/client, the current view's size hasn't changed,
    // so we can't reclaim it without firing on the same value. Don't fire before start or when
    // unmeasured (avoid crushing the shared window with a tiny/unsettled size; reuses the lower-bound check).
    const reassertSize = (): void => {
      if (!started) return;
      const size = measure();
      if (!size) return;
      lastCols = size.cols;
      lastRows = size.rows;
      term.resize(size.cols, size.rows);
      session.resize(size.cols, size.rows);
    };
    reassertSizeRef.current = reassertSize;

    // Shown again, xterm measures its cells only once it draws, so fit after that.
    activateRef.current = (): void => {
      const shown = shownCockpitTerminalId.current;
      if (replayHidden && shown !== null) switchPreview.coverReplay(shown);
      switchPreview.returned();
      blankWatch.seen();
      const drawnLive =
        shown !== null &&
        replaysInFlight.current === 0 &&
        replayedCockpitTerminalId.current === shown &&
        !openLog.isMeasuring();
      if (drawnLive) beginUnasked("switch", performance.now());
      const fitOnDraw = term.onRender(() => {
        fitOnDraw.dispose();
        if (drawnLive) openLog.end("shown");
        applySize();
      });
      if (started) reassertSize();
      else applySize();
      term.focus();
    };

    // Start immediately if measurable. If not yet (right after term.open, cells unsettled), defer to the first onRender.
    applySize();
    term.focus();

    const exitGuard = createClaudeExitGuard(() => Date.now());
    term.attachCustomKeyEventHandler((e) => {
      pastePreview.keydown(e);
      return handleTerminalKey(e, {
        getSelection: selectionToCopy,
        input: sendTyped,
        clipboardEditEnabled: clipboardEditEnabledRef.current,
        toggleFind,
        openClipboardEdit: (text) =>
          openClipboardEdit(text, joinedSelectionOf(term, text)),
        holdClaudeExit: (key) => {
          if (switchPreview.blocksInput()) return true;
          const target = claudeTerminalIdRef.current;
          if (!exitGuard.hold(key, target) || target === null) return false;
          confirmClaudeExit(key, target);
          return true;
        },
      });
    });

    let copyTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleCopy = (): void => {
      if (copyTimer !== null) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copyTimer = null;
        const text = selectionToCopy();
        if (text.trim() === "") return;
        void navigator.clipboard?.writeText(text).catch(() => undefined);
      }, COPY_DEBOUNCE_MS);
    };

    // xterm sends terminal-generated reports through onData alongside keystrokes: focus reports
    // (ESC[I/ESC[O) when focus tracking is on, and query replies (device attributes, XTVERSION,
    // OSC color, cursor position) when capabilities are re-queried on window re-attach. At a bare
    // shell prompt the pty echoes these as garbage, so drop them before sending. If nothing remains
    // after stripping, don't send.
    const disposables = [
      term.onData((d) => {
        const input = stripTerminalReplies(stripFocusReports(d));
        if (input) sendTyped(input);
      }),
      term.onSelectionChange(scheduleCopy),
    ];
    // Runs before xterm's own copy listener on its inner element, which would copy the raw rows.
    const copyWrappedLink = (e: ClipboardEvent): void => {
      const text = selectionToCopy();
      if (!e.clipboardData || text === term.getSelection()) return;
      e.clipboardData.setData("text/plain", text);
      e.preventDefault();
      e.stopPropagation();
    };
    el.addEventListener("copy", copyWrappedLink, true);
    // A switch (and a re-attach) rebuilds this terminal's history: the scrollback is cleared and
    // replayed. The scrolled-up state the shared xterm carries over from the terminal being left
    // would hold the viewport where the clear left it — the top — while the replay piles up below it
    // (issue #426). xterm lets go of that state only on a scroll that actually reaches the bottom, so
    // follow the latest output until the rebuilt terminal has a scrollback to reach one in. Nothing is
    // taken from the reader meanwhile: a viewport with nothing above it is one they cannot scroll
    // either. The alternate screen never has a scrollback and hands the normal buffer's viewport back
    // untouched when the program exits, so wait for it rather than follow every chunk of a TUI.
    // A terminal switched back to while scrolled back into its history returns to that line instead,
    // once its replay reaches past it.
    let followLatest = false;
    // The server redraws the current screen right after a replay ends; the switched-to terminal is
    // ready once that redraw is written, or after a short wait when none comes.
    let redraw: "none" | "ended" | "awaited" | "drawing" = "none";
    let redrawFor: string | null = null;
    let redrawTimer: ReturnType<typeof setTimeout> | null = null;
    const settleRedraw = (): void => {
      if (redrawTimer !== null) clearTimeout(redrawTimer);
      redrawTimer = null;
      openLog.settled();
      if (drawnAgain !== null) {
        redraw = "drawing";
        return;
      }
      redraw = "none";
      if (redrawFor === shownCockpitTerminalId.current) {
        switchPreview.replayReady();
        openLog.end("shown");
      }
    };
    // In the packaged Tauri app the webview is WKWebView, whose user agent has no "Safari" token, so
    // xterm's user-agent-based wheel path is skipped and the wheel does not scroll the scrollback
    // (issue #195). Only there do we take over: on the normal buffer, translate the wheel to a line
    // count and scroll ourselves, returning false to cancel xterm's own handling (no double scroll).
    // A served build in a real browser keeps xterm's native wheel, which already works there. On the
    // alternate buffer we defer to xterm so a full-screen app still receives the wheel as input.
    term.attachCustomWheelEventHandler((e) => {
      if (term.buffer.active.type === "alternate") return true;
      if (activeRef.current && wheelsPastTop(e, term.buffer.active))
        onScrollPastTopRef.current?.();
      if (!isTauri()) return true;
      const el = term.element;
      const cellHeightPx =
        el && term.rows > 0 ? el.clientHeight / term.rows : fontSizeRef.current;
      const lines = wheelDeltaToLines(e, cellHeightPx, term.rows);
      if (lines !== 0) term.scrollLines(lines);
      return false;
    });
    const onReplayEnd = (replayedId?: string): void => {
      replaysInFlight.current = Math.max(0, replaysInFlight.current - 1);
      if (replaysInFlight.current === 0) showReplayed();
      if (replayedId !== undefined) {
        replayedCockpitTerminalId.current = replayedId;
      }
      if (replaysInFlight.current > 0) return;
      if (
        replayedId !== undefined &&
        replayedId !== shownCockpitTerminalId.current
      ) {
        return;
      }
      openLog.replayEnded();
      forgetFoundLine();
      const line = findRestoreLine();
      // The rebuilt history is too short to reach the line.
      if (line !== null && term.buffer.active.baseY <= line) {
        restoreRef.current = null;
      }
      redraw = "ended";
      redrawFor = shownCockpitTerminalId.current;
      if (redrawTimer !== null) clearTimeout(redrawTimer);
      redrawTimer = setTimeout(settleRedraw, REDRAW_SETTLE_MS);
    };
    const writeOutput = createReplayWriter(
      term,
      onReplayEnd,
      (screen) => {
        hideReplay();
        const shown = shownCockpitTerminalId.current;
        if (activeRef.current && shown !== null)
          switchPreview.coverReplay(shown);
        switchPreview.currentScreen(screen);
      },
      () => {
        replaysInFlight.current += 1;
        forgetFoundLine();
      },
      {
        pullBack: (run) => openLog.pullBack(run),
        progressed: () => stallWatch.progressed(unwrittenChars > 0),
      },
    );
    const offData = session.onData((chunk) => {
      const replayStarts = chunk.includes(RESTORE_START);
      const receivedAt = Date.now();
      if (replayStarts) {
        beginUnasked("history_replaced", performance.now());
        blankWatch.rebuilt();
      }
      openLog.received(chunk.length, replayStarts);
      typingLog.received();
      blankWatch.received(chunk);
      if (replayStarts) {
        if (redrawTimer !== null) clearTimeout(redrawTimer);
        redrawTimer = null;
        redraw = "none";
        switchPreview.replayStarted();
      }
      const rebuilt = clearsScrollback(chunk);
      unwrittenChars += chunk.length;
      stallWatch.expect();
      writeOutput.write(chunk, () => {
        unwrittenChars -= chunk.length;
        stallWatch.progressed(unwrittenChars > 0);
        session.notifyWritten(chunk.length);
        typingLog.written();
        if (redraw === "awaited") settleRedraw();
        else if (redraw === "ended") redraw = "awaited";
        pastePreview.written(rebuilt);
        if (rebuilt) {
          followLatest = true;
          replayedCockpitTerminalId.current = shownCockpitTerminalId.current;
          const armed = restoreRef.current;
          if (replayStarts && armed !== null) {
            const inTime =
              armed.replaying ||
              receivedAt - armed.since < SCROLL_RESTORE_WINDOW_MS;
            restoreRef.current = inTime ? { ...armed, replaying: true } : null;
          }
        }
        if (term.buffer.active.type === "alternate") return;
        const restore = restoreRef.current;
        if (restore?.replaying) {
          const line = restoreLine();
          if (reachesLine(line, term.buffer.active.baseY)) {
            // Kept armed through the window: a replay arriving late scrolls back again.
            restoreRef.current = {
              ...restore,
              replaying: false,
              scrolledBack: true,
            };
            scrollInstantly(term, () => term.scrollToLine(line));
            followLatest = false;
            return;
          }
        }
        if (!followLatest) return;
        scrollInstantly(term, () => term.scrollToBottom());
        followLatest = term.buffer.active.baseY === 0;
      });
    });

    // Cell dimensions are unsettled right after term.open, so the first fit (applySize) is a no-op
    // and cols stays frozen too small (black gap to the right of the main area). TerminalView
    // is a single instance and window switches go through session.select, so useEffect does not
    // re-run and the ResizeObserver does not fire because .terminal-view's pixels don't move. So on
    // the first render (onRender), once cells settle, we re-run applySize: start at the actual size if
    // not started, or resize only the delta if already started.
    let firstRenderRefit: { dispose(): void } | null = null;
    firstRenderRefit = term.onRender(() => {
      applySize();
      // Once started, unsubscribe (subsequent dimension changes are picked up by the ResizeObserver).
      if (started) {
        firstRenderRefit?.dispose();
        firstRenderRefit = null;
      }
    });

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => applySize());
      observer.observe(el);
    } else {
      window.addEventListener("resize", applySize);
    }

    return () => {
      if (copyTimer !== null) clearTimeout(copyTimer);
      if (redrawTimer !== null) clearTimeout(redrawTimer);
      stopAwaitingDrawn();
      delete el.dataset.replaying;
      replaysInFlight.current = 0;
      firstRenderRefit?.dispose();
      observer?.disconnect();
      window.removeEventListener("resize", applySize);
      offData();
      offOpening?.();
      openLog.dispose();
      typingLog.dispose();
      openLogRef.current = null;
      blankWatch.dispose();
      stallWatch.dispose();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      offResults.dispose();
      detachPastePreview();
      detachPastScreen();
      imeInputRecorder?.detach();
      detachStrayCompositionEnd();
      textareaEmptier?.detach();
      for (const d of disposables) d.dispose();
      el.removeEventListener("copy", copyWrappedLink, true);
      window.removeEventListener("keydown", trackCmd, true);
      window.removeEventListener("keyup", trackCmd, true);
      window.removeEventListener("blur", releaseCmd);
      codeSpanLinks.dispose();
      linkTargets.dispose();
      writeOutput.dispose();
      term.dispose();
      webglAddonRef.current = null;
      termRef.current = null;
      searchRef.current = null;
      reassertSizeRef.current = () => undefined;
      activateRef.current = () => undefined;
      selectionToCopyRef.current = () => "";
    };
  }, [
    session,
    containerRef,
    termRef,
    searchRef,
    enableWebgl,
    toggleFind,
    openClipboardEdit,
    confirmClaudeExit,
    resetFind,
    setFindResults,
    pastePreview,
    switchPreview,
    pastScreen,
  ]);

  // Switch renderer without rebuilding the terminal so scrollback and decorations survive: disposing
  // the WebGL addon restores xterm's DOM renderer, and re-adding it returns to WebGL.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    if (renderer === "webgl") {
      enableWebgl(term);
    } else {
      webglAddonRef.current?.dispose();
      webglAddonRef.current = null;
    }
  }, [renderer, termRef, enableWebgl]);

  // Layout timing: the switched-to terminal's replay must find its line already set. No terminal
  // shown (another tab is) is no switch: the server keeps the attached one and replays nothing.
  useLayoutEffect(() => {
    const left = shownCockpitTerminalId.current;
    if (cockpitTerminalId === null || cockpitTerminalId === left) return;
    shownCockpitTerminalId.current = cockpitTerminalId;
    typingLogRef.current?.switched();
    const places = scrolledBackPlacesRef.current;
    const term = termRef.current;
    const restore = restoreRef.current;
    const stillRestoring =
      restore?.cockpitTerminalId === left &&
      !restore.scrolledBack &&
      (restore.replaying ||
        Date.now() - restore.since < SCROLL_RESTORE_WINDOW_MS);
    // Only a terminal shown live is remembered: a cached screen still on top says nothing new.
    const showsLeftLive =
      left !== null &&
      term !== null &&
      replayedCockpitTerminalId.current === left &&
      switchPreview.isLive();
    if (showsLeftLive && !stillRestoring) {
      const place = rememberedPlace(term.buffer.active, term.cols);
      if (place === null) places.delete(left);
      else places.set(left, place);
    }
    const holdsTarget =
      replaysInFlight.current === 0 &&
      replayedCockpitTerminalId.current === cockpitTerminalId;
    switchPreview.switched(left, cockpitTerminalId, showsLeftLive, holdsTarget);
    if (holdsTarget) openLogRef.current?.end("shown");
    const place = places.get(cockpitTerminalId);
    restoreRef.current =
      place === undefined
        ? null
        : {
            cockpitTerminalId,
            place,
            found: null,
            since: Date.now(),
            replaying: false,
            scrolledBack: false,
          };
  }, [cockpitTerminalId, termRef, switchPreview]);

  // When focusNonce increments on new session creation, return focus to the terminal.
  // Don't fire on initial mount (initial value 0) or when unchanged. A disposed term is set to
  // termRef=null in cleanup, so we don't touch it.
  const prevFocusNonce = useRef(focusNonce);
  useEffect(() => {
    if (focusNonce === prevFocusNonce.current) return;
    prevFocusNonce.current = focusNonce;
    termRef.current?.focus();
  }, [focusNonce, termRef]);

  // When resizeNonce increments on a window/tab switch, force-resend a resize at the current view's actual size.
  // Don't fire on initial mount (initial value 0) or when unchanged. A disposed instance is already no-op'd in cleanup.
  const prevResizeNonce = useRef(resizeNonce);
  useEffect(() => {
    if (resizeNonce === prevResizeNonce.current) return;
    prevResizeNonce.current = resizeNonce;
    reassertSizeRef.current();
  }, [resizeNonce]);

  const wasActive = useRef(active);
  useEffect(() => {
    if (active === wasActive.current) return;
    wasActive.current = active;
    if (active) activateRef.current();
    else openLogRef.current?.end("left");
  }, [active]);

  // Apply a font-size change to the live terminal. Not on initial mount (already built with it):
  // the construction effect reads fontSizeRef, so we only handle later changes here. After updating
  // the cell size we re-fit so cols/rows track the new metrics (the ResizeObserver watches the
  // container's pixels, which don't move on a font change, so it wouldn't fire on its own).
  const prevFontSize = useRef(fontSize);
  useEffect(() => {
    if (fontSize === prevFontSize.current) return;
    prevFontSize.current = fontSize;
    const term = termRef.current;
    if (!term) return;
    term.options.fontSize = fontSize;
    reassertSizeRef.current();
  }, [fontSize, termRef]);

  return useMemo(
    () => ({
      selectionToCopy: () => selectionToCopyRef.current(),
    }),
    [],
  );
}
