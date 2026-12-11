import { isTauri } from "@tauri-apps/api/core";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import type { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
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
import { wheelsPastTop } from "../lib/past-screen.js";
import {
  checkProgramWidth,
  NO_PROGRAM_WIDTH_RECOVERY,
  type ProgramWidthRecovery,
  type ProgramWidthVerdict,
  recoveryEnded,
} from "../lib/program-width-recovery.js";
import {
  isValidSize,
  shouldSendResize,
  type TerminalSize,
} from "../lib/terminal-fit.js";
import {
  copyTextOfSelection,
  linkHandlerOpeningWith,
  trackLinkTargets,
} from "../lib/terminal-links.js";
import {
  type OpeningCause,
  TerminalOpenLog,
  takeSwitchTime,
} from "../lib/terminal-open-log.js";
import {
  createReplaySizedWriter,
  RESTORE_START,
} from "../lib/terminal-replay-size.js";
import { stripTerminalReplies } from "../lib/terminal-reply.js";
import {
  rememberedLine,
  restoreStep,
  SCROLL_RESTORE_WINDOW_MS,
} from "../lib/terminal-scroll-memory.js";
import { clearsScrollback } from "../lib/terminal-scrollback-clear.js";
import type { SearchResults } from "../lib/terminal-search.js";
import { wheelDeltaToLines } from "../lib/terminal-wheel.js";
import { showsProgramWiderThanView } from "../lib/terminal-wrap-mismatch.js";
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
/** How long the view keeps its size for a resize made during a replay to count as over. */
const RESIZE_SETTLE_MS = 150;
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
  openClipboardEdit(text: string): void;
  confirmClaudeExit(key: ExitKey, claudeTerminalId: string): void;
  resetFind(): void;
  setFindResults(results: SearchResults): void;
  pastePreview: PastePreviewWiring;
  switchPreview: SwitchPreviewWiring;
  pastScreen: PastScreenWiring;
  /** Shown to the viewer; a terminal kept live in the background is not. */
  active: boolean;
  /** The size to keep to while it cannot be measured (laid out hidden): the size of the one shown. */
  startSize: TerminalSize | null;
  /** Its history has been written once since it attached. */
  onLive?(): void;
  /** The cells its buffer holds, reported as output arrives. */
  onCells?(cells: number): void;
  /** The size it measured to. */
  onSize?(size: TerminalSize): void;
  /** Whether the program still draws wider than this view after everything to recover from it was tried. */
  onProgramWiderThanView?(unfixed: boolean): void;
  /** The wheel turned up with the whole history already in view: the reader wants what came before it. */
  onScrollPastTop?(): void;
}

const CELLS_REPORT_INTERVAL_MS = 1000;
const WIDTH_CHECK_SETTLE_MS = 500;
/** term.resize and input travel on separate sockets; the wait keeps the redraw behind the resize. */
const REDRAW_AFTER_RESIZE_MS = 200;
/** How long a step against a mismatch gets to reach the screen before the next look. */
const RECOVERY_SETTLE_MS = 1000;
const REDRAW_KEY = "\x0c";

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
  startSize,
  onLive,
  onCells,
  onSize,
  onProgramWiderThanView,
  onScrollPastTop,
}: XtermTerminalDeps): {
  fixProgramWidth(): void;
  /** The selection as a copy writes it (a URL wrapped across rows comes out whole); empty when none. */
  selectionToCopy(): string;
} {
  const activeRef = useRef(active);
  activeRef.current = active;
  const reassertSizeRef = useRef<() => void>(() => undefined);
  const activateRef = useRef<() => void>(() => undefined);
  const applySizeRef = useRef<() => void>(() => undefined);
  const startSizeRef = useRef(startSize);
  startSizeRef.current = startSize;
  const onLiveRef = useRef(onLive);
  onLiveRef.current = onLive;
  const onCellsRef = useRef(onCells);
  onCellsRef.current = onCells;
  const onSizeRef = useRef(onSize);
  onSizeRef.current = onSize;
  const onProgramWiderThanViewRef = useRef(onProgramWiderThanView);
  onProgramWiderThanViewRef.current = onProgramWiderThanView;
  const onScrollPastTopRef = useRef(onScrollPastTop);
  onScrollPastTopRef.current = onScrollPastTop;
  const fixProgramWidthRef = useRef<() => void>(() => undefined);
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
  const scrolledBackLinesRef = useRef(new Map<string, number>());
  const restoreRef = useRef<{
    cockpitTerminalId: string;
    line: number;
    since: number;
    replaying: boolean;
    scrolledBack: boolean;
  } | null>(null);
  const shownCockpitTerminalId = useRef(cockpitTerminalId);
  /** Whose history the shared xterm holds: the one shown when its replay was written. */
  const replayedCockpitTerminalId = useRef<string | null>(null);
  const widthRecoveries = useRef(
    new Map<string | null, ProgramWidthRecovery>(),
  );
  /** Replays received but not yet written to their end: the shared xterm is about to hold another history. */
  const replaysInFlight = useRef(0);
  const openLogRef = useRef<TerminalOpenLog | null>(null);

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
    term.options.linkHandler = linkHandlerOpeningWith(
      (uri) => void openInBrowser(uri),
    );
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
    const beginUnasked = (
      cause: OpeningCause,
      since: number,
      keptLive: boolean,
    ): void => {
      const shown = shownCockpitTerminalId.current;
      if (shown === null || openLog.isMeasuring()) return;
      openLog.begin(
        { opId: crypto.randomUUID(), cockpitTerminalId: shown, cause, since },
        { keptLive },
      );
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
    const onVisibilityChange = (): void => {
      if (!document.hidden) blankWatch.seen();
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

    if (rendererRef.current === "webgl") enableWebgl(term);
    const detachPastePreview = pastePreview.attach(term);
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
    let reportedSize: TerminalSize | null = null;
    const reportSize = (size: TerminalSize): void => {
      if (reportedSize && !shouldSendResize(reportedSize, size)) return;
      reportedSize = size;
      onSizeRef.current?.(size);
    };

    // xterm draws nothing while its screen is out of view, and a replay resizes it hundreds of times:
    // drawn, each resize takes WebKit some 35 ms.
    let replayHidden = false;
    const hideReplay = (): void => {
      replayHidden = true;
      stopAwaitingDrawn();
      el.dataset.replaying = "";
      term.options.screenReaderMode = false;
    };
    let sizeOwed = false;
    let owedSizeTimer: ReturnType<typeof setTimeout> | null = null;
    const payOwedSize = (): void => {
      if (owedSizeTimer !== null) clearTimeout(owedSizeTimer);
      owedSizeTimer = setTimeout(() => {
        owedSizeTimer = null;
        if (replayHidden) return;
        sizeOwed = false;
        applySize();
      }, RESIZE_SETTLE_MS);
    };
    const oweSize = (): void => {
      sizeOwed = true;
      if (!replayHidden) payOwedSize();
    };
    const holdsSize = (): boolean => replayHidden || sizeOwed;
    const showReplayed = (): void => {
      if (!replayHidden) return;
      replayHidden = false;
      delete el.dataset.replaying;
      term.options.screenReaderMode = buildTerminalOptions().screenReaderMode;
      if (sizeOwed) payOwedSize();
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
    // Hidden, xterm's scrollbar goes by the heights the history was resized through and moves the view
    // off the latest output. Scrolling a line has it read the height again.
    const scrollAfterReplay = (): void => {
      if (term.buffer.active.baseY === 0) return;
      const restore = restoreRef.current;
      scrollInstantly(term, () => {
        term.scrollLines(-1);
        if (restore?.scrolledBack) term.scrollToLine(restore.line);
        else term.scrollToBottom();
      });
    };

    // Unify start / resize on the measured actual size. If term.open runs at 80x24 while cells
    // are still unsettled, the owned PTY gets pinned to 80x24, causing Claude to flap on
    // re-render (endless footer repetition). So we don't start until an actual size is available.
    const applySize = (): void => {
      const measured = measure();
      if (measured) reportSize(measured);
      const size = measured ?? startSizeRef.current;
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
      if (holdsSize()) {
        oweSize();
        return;
      }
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
    const reassertSize = (): boolean => {
      if (!started) return false;
      const size = measure();
      if (!size) return false;
      reportSize(size);
      if (holdsSize()) {
        if (shouldSendResize({ cols: lastCols, rows: lastRows }, size))
          oweSize();
        else session.resize(size.cols, size.rows);
        return false;
      }
      lastCols = size.cols;
      lastRows = size.rows;
      term.resize(size.cols, size.rows);
      session.resize(size.cols, size.rows);
      return true;
    };
    reassertSizeRef.current = reassertSize;
    applySizeRef.current = applySize;

    let widthCheckTimer: ReturnType<typeof setTimeout> | null = null;
    let redrawKeyTimer: ReturnType<typeof setTimeout> | null = null;
    /** False when the server cannot be reached, and so neither can a resize. */
    const reportWidth = ({ report }: ProgramWidthVerdict): boolean => {
      if (report === null) return true;
      const fits = measure();
      return (
        session.reportWidthMismatch?.({
          ...report,
          viewCols: term.cols,
          viewRows: term.rows,
          ...(fits ? { fitCols: fits.cols } : {}),
        }) ?? true
      );
    };
    const lookAtProgramWidth = (): void => {
      widthCheckTimer = null;
      if (!activeRef.current || replaysInFlight.current > 0) return;
      const shown = shownCockpitTerminalId.current;
      // Right after a switch the screen can still be the terminal's that was left.
      const drawn = replayedCockpitTerminalId.current;
      if (drawn !== null && drawn !== shown) return;
      const mismatch = showsProgramWiderThanView(term);
      const verdict = checkProgramWidth(
        widthRecoveries.current.get(shown) ?? NO_PROGRAM_WIDTH_RECOVERY,
        {
          mismatch,
          claudeRunning:
            shown !== null && claudeTerminalIdRef.current === shown,
          now: Date.now(),
        },
      );
      // Reported ahead of the resize, so the server records the sizes as they were.
      if (
        mismatch &&
        (switchPreview.blocksInput() ||
          measure() === null ||
          !reportWidth(verdict))
      ) {
        scheduleWidthCheck();
        return;
      }
      if (!mismatch) reportWidth(verdict);
      widthRecoveries.current.set(shown, verdict.next);
      onProgramWiderThanViewRef.current?.(verdict.next.unfixed);
      if (verdict.act === "none") return;
      if (verdict.act === "resize") reassertSize();
      else sendInput(REDRAW_KEY);
      widthCheckTimer = setTimeout(lookAtProgramWidth, RECOVERY_SETTLE_MS);
    };
    // Not pushed back by later output: a working Claude Code redraws its spinner without pause.
    const scheduleWidthCheck = (): void => {
      if (widthCheckTimer !== null) return;
      widthCheckTimer = setTimeout(lookAtProgramWidth, WIDTH_CHECK_SETTLE_MS);
    };
    fixProgramWidthRef.current = (): void => {
      // A check already pending would read the screen before the redraw and bring the notice back.
      if (widthCheckTimer !== null) clearTimeout(widthCheckTimer);
      widthCheckTimer = null;
      onProgramWiderThanViewRef.current?.(false);
      term.focus();
      if (!reassertSize()) return;
      const fixing = shownCockpitTerminalId.current;
      if (redrawKeyTimer !== null) clearTimeout(redrawKeyTimer);
      redrawKeyTimer = setTimeout(() => {
        redrawKeyTimer = null;
        if (shownCockpitTerminalId.current === fixing) sendInput(REDRAW_KEY);
      }, REDRAW_AFTER_RESIZE_MS);
    };
    // Opened hidden, xterm measures its cells only once it is shown and draws, so fit after that.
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
      if (drawnLive) beginUnasked("switch", takeSwitchTime(shown), true);
      const fitOnDraw = term.onRender(() => {
        fitOnDraw.dispose();
        if (drawnLive) openLog.end("shown");
        applySize();
      });
      if (started) reassertSize();
      else applySize();
      scheduleWidthCheck();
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
        openClipboardEdit,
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
    let cellsReportedAt = Number.NEGATIVE_INFINITY;
    const reportCells = (): void => {
      cellsReportedAt = Date.now();
      onCellsRef.current?.(term.buffer.normal.length * term.cols);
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
      const restore = restoreRef.current;
      // The line left at had nothing below it yet: there is no newer output to hold the view above.
      if (restore && term.buffer.active.baseY <= restore.line) {
        restoreRef.current = null;
      }
      onLiveRef.current?.();
      reportCells();
      redraw = "ended";
      redrawFor = shownCockpitTerminalId.current;
      if (redrawTimer !== null) clearTimeout(redrawTimer);
      redrawTimer = setTimeout(settleRedraw, REDRAW_SETTLE_MS);
    };
    const measuredTerm: Parameters<typeof createReplaySizedWriter>[0] = {
      get buffer() {
        return term.buffer;
      },
      get cols() {
        return term.cols;
      },
      get rows() {
        return term.rows;
      },
      hasSelection: () => term.hasSelection(),
      resize: (cols, rows) => openLog.resize(() => term.resize(cols, rows)),
      write: (data, done) => term.write(data, done),
    };
    const writeOutput = createReplaySizedWriter(
      measuredTerm,
      () => (started ? { cols: lastCols, rows: lastRows } : null),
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
      },
      () => openLog.pulledBack(),
    );
    const offData = session.onData((chunk) => {
      const replayStarts = chunk.includes(RESTORE_START);
      if (replayStarts) {
        beginUnasked("history_replaced", performance.now(), false);
        blankWatch.rebuilt();
      }
      openLog.received(chunk.length, replayStarts);
      blankWatch.received(chunk);
      if (replayStarts) {
        if (redrawTimer !== null) clearTimeout(redrawTimer);
        redrawTimer = null;
        redraw = "none";
        switchPreview.replayStarted();
      }
      const rebuilt = clearsScrollback(chunk);
      writeOutput.write(chunk, () => {
        session.notifyWritten(chunk.length);
        scheduleWidthCheck();
        if (Date.now() - cellsReportedAt >= CELLS_REPORT_INTERVAL_MS)
          reportCells();
        if (redraw === "awaited") settleRedraw();
        else if (redraw === "ended") redraw = "awaited";
        pastePreview.written(rebuilt);
        if (rebuilt) {
          followLatest = true;
          replayedCockpitTerminalId.current = shownCockpitTerminalId.current;
          const armed = restoreRef.current;
          if (armed !== null)
            restoreRef.current = { ...armed, replaying: true };
        }
        if (term.buffer.active.type === "alternate") return;
        const restore = restoreRef.current;
        if (restore?.replaying) {
          const { line, since } = restore;
          const step = restoreStep(
            line,
            term.buffer.active.baseY,
            Date.now() - since,
          );
          if (step === "give-up") restoreRef.current = null;
          if (step === "scroll") {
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
      if (owedSizeTimer !== null) clearTimeout(owedSizeTimer);
      stopAwaitingDrawn();
      delete el.dataset.replaying;
      replaysInFlight.current = 0;
      if (widthCheckTimer !== null) clearTimeout(widthCheckTimer);
      if (redrawKeyTimer !== null) clearTimeout(redrawKeyTimer);
      firstRenderRefit?.dispose();
      observer?.disconnect();
      window.removeEventListener("resize", applySize);
      offData();
      offOpening?.();
      openLog.dispose();
      openLogRef.current = null;
      blankWatch.dispose();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      offResults.dispose();
      detachPastePreview();
      detachPastScreen();
      imeInputRecorder?.detach();
      detachStrayCompositionEnd();
      textareaEmptier?.detach();
      for (const d of disposables) d.dispose();
      el.removeEventListener("copy", copyWrappedLink, true);
      linkTargets.dispose();
      writeOutput.dispose();
      term.dispose();
      webglAddonRef.current = null;
      termRef.current = null;
      searchRef.current = null;
      reassertSizeRef.current = () => undefined;
      activateRef.current = () => undefined;
      applySizeRef.current = () => undefined;
      fixProgramWidthRef.current = () => undefined;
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
    const recovery = widthRecoveries.current.get(cockpitTerminalId);
    if (recovery && recoveryEnded(recovery, Date.now()))
      widthRecoveries.current.delete(cockpitTerminalId);
    const lines = scrolledBackLinesRef.current;
    const term = termRef.current;
    const restore = restoreRef.current;
    const stillRestoring =
      restore?.cockpitTerminalId === left &&
      !restore.scrolledBack &&
      Date.now() - restore.since < SCROLL_RESTORE_WINDOW_MS;
    // Only a terminal shown live is remembered: a cached screen still on top says nothing new.
    const showsLeftLive =
      left !== null &&
      term !== null &&
      replayedCockpitTerminalId.current === left &&
      switchPreview.isLive();
    if (showsLeftLive && !stillRestoring) {
      const line = rememberedLine(term.buffer.active);
      if (line === null) lines.delete(left);
      else lines.set(left, line);
    }
    const holdsTarget =
      replaysInFlight.current === 0 &&
      replayedCockpitTerminalId.current === cockpitTerminalId;
    switchPreview.switched(left, cockpitTerminalId, showsLeftLive, holdsTarget);
    if (holdsTarget) openLogRef.current?.end("shown");
    const line = lines.get(cockpitTerminalId);
    restoreRef.current =
      line === undefined
        ? null
        : {
            cockpitTerminalId,
            line,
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

  useEffect(() => {
    if (startSize !== null && !active) applySizeRef.current();
  }, [startSize, active]);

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
      fixProgramWidth: () => fixProgramWidthRef.current(),
      selectionToCopy: () => selectionToCopyRef.current(),
    }),
    [],
  );
}
