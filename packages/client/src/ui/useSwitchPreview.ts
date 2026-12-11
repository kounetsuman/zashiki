import { Unicode11Addon } from "@xterm/addon-unicode11";
import type { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import type { TerminalSize } from "@zashiki/shared";
import {
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  blocksInput,
  currentScreenShown,
  interacted,
  LIVE,
  type LoadKind,
  replayReady,
  replayStarted,
  returned,
  SLOW_LOAD_MS,
  type SwitchPreview,
  shouldReveal,
  slowLoad,
  switched,
  wheelLoadKind,
} from "../lib/switch-preview.js";
import {
  type CurrentScreenMarker,
  MAX_REPLAY_ROWS,
} from "../lib/terminal-replay-size.js";
import {
  captureScreen,
  clearedScreen,
  dimmedEcho,
  paintScreen,
  type ScreenSnapshot,
} from "../lib/terminal-screen-snapshot.js";
import { wheelDeltaToLines } from "../lib/terminal-wheel.js";
import { buildPreviewTerminalOptions } from "./terminal-options.js";
import type { XtermRenderer } from "./xterm-renderer.js";
import { loadWebglRenderer } from "./xterm-webgl.js";

/** How the main terminal hands the moments a cached screen depends on to the preview. */
export interface SwitchPreviewWiring {
  /**
   * A switch from `left` to `target`, while the shared terminal still shows `left`. Its screen is kept
   * when `captureLeft` (the terminal shows `left` live) and the cached screen of `target` is shown.
   * When the shared terminal still `holdsTarget`'s history the server may replay nothing, so it
   * counts as ready until a replay starts arriving.
   */
  switched(
    left: string | null,
    target: string,
    captureLeft: boolean,
    holdsTarget: boolean,
  ): void;
  /** Whether the main area shows the live terminal rather than a cached screen. */
  isLive(): boolean;
  /** Whether the viewer's input is dropped because the hand-over wait is on screen. */
  blocksInput(): boolean;
  /**
   * The live terminal of `cockpitTerminalId` is being rebuilt by a replay no switch asked for (first
   * launch, reconnect): it is covered and waited for like one just switched to.
   */
  coverReplay(cockpitTerminalId: string): void;
  /** The main area came back into view, as from a pop-out window: a wait still on is timed anew. */
  returned(): void;
  /** A replay began arriving behind the cached screen. */
  replayStarted(): void;
  /** The switched-to terminal's history is rebuilt behind the cached screen. */
  replayReady(): void;
  /** Input sent while the cached screen is shown is drawn on it, dimmed. */
  input(data: string): void;
  /**
   * The server's current screen of a terminal, which replaces the cached screen of the one switched
   * to. A screen left scrolled back into its history stays: it shows where the viewer was reading.
   */
  currentScreen(screen: CurrentScreenMarker): void;
}

/** Whether the cover is up: a cover already up stays while the next screen is being drawn. */
function keepCoverUntilDrawn(
  state: SwitchPreview,
  paint: { asked: number; drawn: number },
  wasShown: boolean,
): boolean {
  if (state.phase !== "cached") return false;
  return paint.drawn === paint.asked || wasShown;
}

export interface LoadWait {
  readonly kind: LoadKind;
  readonly since: number;
}

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);

const PAST_SCREEN_TAG = ".past-screen-tag";

/**
 * Shows each Cockpit Terminal's last screen the moment it is switched to, in a second terminal laid
 * over the shared one while the server rebuilds the switched-to history behind it. Scrolling or typing
 * hands over to the live terminal; a hand-over still waiting after `SLOW_LOAD_MS` is reported through
 * `wait` and `onSlowLoad`.
 */
export function useSwitchPreview({
  termRef,
  previewRef,
  stackRef,
  fontSize,
  renderer,
  onSlowLoad,
}: {
  termRef: RefObject<Terminal | null>;
  previewRef: RefObject<HTMLDivElement | null>;
  stackRef: RefObject<HTMLDivElement | null>;
  fontSize: number;
  renderer: XtermRenderer;
  /** The Cockpit Terminal whose hand-over is running slow, or null once none is. */
  onSlowLoad?(cockpitTerminalId: string | null): void;
}): {
  wiring: SwitchPreviewWiring;
  shown: boolean;
  wait: LoadWait | null;
  /** The cached screen shown is one left scrolled back into its history. */
  past: boolean;
  /** Hands over to the live terminal as soon as its history is rebuilt. */
  handOver(): void;
  /** The wait indicator came on or went off screen. */
  noteWaitShown(shown: boolean): void;
} {
  const [shown, setShown] = useState(false);
  const [scrolledBack, setScrolledBack] = useState(false);
  const scrolledBackRef = useRef(false);
  const [wait, setWait] = useState<LoadWait | null>(null);
  const waitShownRef = useRef(false);
  const noteWaitShown = useCallback((shown: boolean): void => {
    waitShownRef.current = shown;
  }, []);
  const inputBlocked = useCallback(
    (): boolean =>
      waitShownRef.current && blocksInput(stateRef.current, Date.now()),
    [],
  );
  const stateRef = useRef<SwitchPreview>(LIVE);
  const snapshotsRef = useRef(new Map<string, ScreenSnapshot>());
  const previewTermRef = useRef<Terminal | null>(null);
  const pendingLinesRef = useRef(0);
  /** Keys typed on the cover since the switch, drawn again on any screen that replaces it. */
  const echoRef = useRef("");
  /** The latest paint asked of the preview, and the latest one it has finished drawing. */
  const paintRef = useRef({ asked: 0, drawn: 0 });
  const slowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reportedSlowRef = useRef<string | null>(null);
  const fontSizeRef = useRef(fontSize);
  fontSizeRef.current = fontSize;
  const rendererRef = useRef(renderer);
  rendererRef.current = renderer;
  const onSlowLoadRef = useRef(onSlowLoad);
  onSlowLoadRef.current = onSlowLoad;

  const reportSlow = useCallback((cockpitTerminalId: string | null): void => {
    if (reportedSlowRef.current === cockpitTerminalId) return;
    reportedSlowRef.current = cockpitTerminalId;
    onSlowLoadRef.current?.(cockpitTerminalId);
  }, []);

  const previewWebglRef = useRef<WebglAddon | null>(null);
  const enablePreviewWebgl = useCallback((preview: Terminal): void => {
    if (previewWebglRef.current) return;
    previewWebglRef.current = loadWebglRenderer(preview, () => {
      previewWebglRef.current = null;
    });
  }, []);

  const ensurePreview = useCallback((): Terminal | null => {
    if (previewTermRef.current) return previewTermRef.current;
    const el = previewRef.current;
    if (!el) return null;
    const preview = new Terminal({
      ...buildPreviewTerminalOptions(fontSizeRef.current),
      disableStdin: true,
      screenReaderMode: false,
      scrollback: MAX_REPLAY_ROWS,
    });
    preview.loadAddon(new Unicode11Addon());
    preview.unicode.activeVersion = "11";
    preview.open(el);
    if (rendererRef.current === "webgl") enablePreviewWebgl(preview);
    previewTermRef.current = preview;
    return preview;
  }, [previewRef, enablePreviewWebgl]);

  useEffect(() => {
    const preview = previewTermRef.current;
    if (!preview) return;
    if (renderer === "webgl") {
      enablePreviewWebgl(preview);
    } else {
      previewWebglRef.current?.dispose();
      previewWebglRef.current = null;
    }
  }, [renderer, enablePreviewWebgl]);

  const publish = useCallback((): void => {
    const state = stateRef.current;
    if (slowTimerRef.current !== null) clearTimeout(slowTimerRef.current);
    slowTimerRef.current = null;
    const paint = paintRef.current;
    setShown((was) => keepCoverUntilDrawn(state, paint, was));
    const waiting =
      state.phase === "cached" && !state.ready ? state.request : null;
    setWait(waiting);
    const now = Date.now();
    const slow = slowLoad(state, now);
    reportSlow(slow?.cockpitTerminalId ?? null);
    if (!waiting || slow) return;
    slowTimerRef.current = setTimeout(
      publish,
      waiting.since + SLOW_LOAD_MS - now,
    );
  }, [reportSlow]);

  const reveal = useCallback((): void => {
    stateRef.current = LIVE;
    const lines = pendingLinesRef.current;
    pendingLinesRef.current = 0;
    if (lines !== 0) termRef.current?.scrollLines(lines);
    publish();
  }, [publish, termRef]);

  const advance = useCallback(
    (next: SwitchPreview): void => {
      stateRef.current = next;
      if (shouldReveal(next)) reveal();
      else publish();
    },
    [publish, reveal],
  );

  const interact = useCallback(
    (kind: LoadKind): void => {
      if (stateRef.current.phase === "live") return;
      advance(interacted(stateRef.current, kind, Date.now()));
    },
    [advance],
  );

  const paintPreview = useCallback(
    (
      preview: Terminal,
      cols: number,
      rows: number,
      text: string,
      onDrawn?: () => void,
      shownSize?: TerminalSize,
    ): void => {
      preview.resize(cols, rows);
      const asked = ++paintRef.current.asked;
      const typedBefore = echoRef.current.length;
      const isLatest = (): boolean => paintRef.current.asked === asked;
      const drawn = (): void => {
        if (!isLatest()) return;
        const typedMeanwhile = echoRef.current.slice(typedBefore);
        if (typedMeanwhile) preview.write(typedMeanwhile);
        paintRef.current.drawn = asked;
        onDrawn?.();
        publish();
      };
      preview.write(text, () => {
        if (!isLatest()) return;
        if (
          !shownSize ||
          (shownSize.cols === cols && shownSize.rows === rows)
        ) {
          drawn();
          return;
        }
        // Resized with its cursor on the last row, the screen keeps its bottom row at the bottom.
        const { cursorX, cursorY } = preview.buffer.active;
        preview.write(`\x1b[${rows};1H`, () => {
          // xterm re-parses the chunk it is in the middle of when resized inside a write callback.
          queueMicrotask(() => {
            if (!isLatest()) return;
            preview.resize(shownSize.cols, shownSize.rows);
            const y = Math.min(
              Math.max(cursorY + shownSize.rows - rows, 0),
              shownSize.rows - 1,
            );
            preview.write(`\x1b[${y + 1};${cursorX + 1}H`, drawn);
          });
        });
      });
    },
    [publish],
  );

  const coverWith = useCallback(
    (snapshot: ScreenSnapshot | undefined): void => {
      pendingLinesRef.current = 0;
      echoRef.current = "";
      const scrolledBack = snapshot !== undefined && snapshot.cursor === null;
      scrolledBackRef.current = scrolledBack;
      const term = termRef.current;
      const preview = ensurePreview();
      if (!preview || !term) return;
      preview.options.fontSize = fontSizeRef.current;
      paintPreview(
        preview,
        snapshot?.cols ?? term.cols,
        snapshot?.rows.length || term.rows,
        paintScreen(snapshot ?? { cols: term.cols, rows: [], cursor: null }),
        () => setScrolledBack(scrolledBack),
      );
    },
    [ensurePreview, paintPreview, termRef],
  );

  const wiring = useMemo<SwitchPreviewWiring>(
    () => ({
      switched(left, target, captureLeft, holdsTarget) {
        const term = termRef.current;
        if (term && left !== null && captureLeft) {
          snapshotsRef.current.set(
            left,
            captureScreen(term.buffer.active, term.cols, term.rows),
          );
        }
        const snapshot = snapshotsRef.current.get(target);
        coverWith(snapshot);
        const next = switched(target, snapshot !== undefined, Date.now());
        advance(holdsTarget ? replayReady(next) : next);
      },
      isLive: () => stateRef.current.phase === "live",
      blocksInput: inputBlocked,
      coverReplay(cockpitTerminalId) {
        if (stateRef.current.phase !== "live") return;
        coverWith(undefined);
        advance(switched(cockpitTerminalId, false, Date.now()));
      },
      returned() {
        if (stateRef.current.phase !== "live")
          advance(returned(stateRef.current, Date.now()));
      },
      replayStarted() {
        stateRef.current = replayStarted(stateRef.current);
      },
      replayReady() {
        advance(replayReady(stateRef.current));
      },
      input(data) {
        if (stateRef.current.phase === "live") return;
        const echo = dimmedEcho(data);
        echoRef.current += echo;
        const painting = paintRef.current.drawn !== paintRef.current.asked;
        if (echo && !painting) previewTermRef.current?.write(echo);
        interact("live");
      },
      currentScreen({ cockpitTerminalId, size, contents }) {
        const state = stateRef.current;
        if (state.phase === "live" || scrolledBackRef.current) return;
        if (state.cockpitTerminalId !== cockpitTerminalId) return;
        const preview = previewTermRef.current;
        if (!preview) return;
        // The terminal ends at its own size with the screen's last row at the bottom; so does the cover.
        const term = termRef.current;
        const shownSize = term ? { cols: term.cols, rows: term.rows } : size;
        paintPreview(
          preview,
          size.cols,
          size.rows,
          clearedScreen(
            contents,
            size.rows,
            Math.max(0, shownSize.rows - size.rows),
          ) + echoRef.current,
          () => setScrolledBack(false),
          shownSize,
        );
        advance(currentScreenShown(state, cockpitTerminalId));
      },
    }),
    [advance, coverWith, inputBlocked, interact, paintPreview, termRef],
  );

  useEffect(() => {
    const stack = stackRef.current;
    if (!stack) return;
    const onWheel = (e: WheelEvent): void => {
      if (stateRef.current.phase === "live") return;
      e.preventDefault();
      e.stopPropagation();
      if (inputBlocked()) return;
      const term = termRef.current;
      const rows = term?.rows ?? 0;
      const cellHeightPx =
        term?.element && rows > 0
          ? term.element.clientHeight / rows
          : fontSizeRef.current;
      const lines = wheelDeltaToLines(e, cellHeightPx, rows);
      if (lines === 0) return;
      pendingLinesRef.current += lines;
      interact(wheelLoadKind(lines));
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.metaKey || MODIFIER_KEYS.has(e.key)) return;
      interact("live");
    };
    // The past-screen tag hands over on its click; taking the press would hide it before the click.
    const onPointerDown = (e: PointerEvent): void => {
      if (e.target instanceof Element && e.target.closest(PAST_SCREEN_TAG))
        return;
      interact("live");
    };
    stack.addEventListener("wheel", onWheel, { capture: true, passive: false });
    stack.addEventListener("keydown", onKeyDown, { capture: true });
    stack.addEventListener("pointerdown", onPointerDown, { capture: true });
    return () => {
      stack.removeEventListener("wheel", onWheel, { capture: true });
      stack.removeEventListener("keydown", onKeyDown, { capture: true });
      stack.removeEventListener("pointerdown", onPointerDown, {
        capture: true,
      });
    };
  }, [stackRef, termRef, interact, inputBlocked]);

  useEffect(
    () => () => {
      if (slowTimerRef.current !== null) clearTimeout(slowTimerRef.current);
      previewTermRef.current?.dispose();
      previewTermRef.current = null;
      previewWebglRef.current = null;
      onSlowLoadRef.current?.(null);
    },
    [],
  );

  const handOver = useCallback((): void => interact("live"), [interact]);

  return {
    wiring,
    shown,
    wait,
    past: shown && scrolledBack,
    handOver,
    noteWaitShown,
  };
}
