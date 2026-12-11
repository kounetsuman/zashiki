// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ILink, ILinkProvider } from "@xterm/xterm";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BLANK_CHECK_MS } from "../lib/blank-terminal.js";
import { clientLog } from "../lib/client-log.js";
import type { OpeningListener } from "../lib/terminal-open-log.js";
import { RESTORE_START } from "../lib/terminal-replay-size.js";
import { SCROLL_RESTORE_WINDOW_MS } from "../lib/terminal-scroll-memory.js";
import { TerminalView, type TerminalViewSession } from "./TerminalView.js";
import { DEFAULT_TERMINAL_FONT_SIZE } from "./terminal-font-size.js";
import {
  buildTerminalOptions,
  TERMINAL_SCROLLBACK_LINES,
} from "./terminal-options.js";

const share = vi.hoisted(() => ({
  canShareText: vi.fn(() => true),
  shareText: vi.fn(async () => undefined),
}));
vi.mock("../lib/share-text.js", () => share);

const { MockTerminal } = vi.hoisted(() => {
  class MockTerminal {
    static instances: MockTerminal[] = [];
    cols = 80;
    rows = 24;
    openedIn: unknown = null;
    written: string[] = [];
    selection = "";
    disposed = false;
    focusCount = 0;
    private dataHandler: ((d: string) => void) | null = null;
    private selectionHandler: (() => void) | null = null;
    private keyHandler: ((e: KeyboardEvent) => boolean) | null = null;
    private renderHandler: (() => void) | null = null;
    renderDisposed = false;
    unicode = { activeVersion: "6" };
    options: {
      fontSize?: number;
      smoothScrollDuration?: number;
      scrollback?: number;
    } = {};
    element: HTMLElement | null = null;
    /** The buffer's text, one string per line, read through buffer.active.getLine. */
    lines: string[] = [];
    linkProviders: ILinkProvider[] = [];
    buffer = {
      get normal() {
        return this.active;
      },
      onBufferChange: () => ({ dispose: () => undefined }),
      active: {
        baseY: 0,
        viewportY: 0,
        cursorX: 0,
        cursorY: 0,
        type: "normal" as "normal" | "alternate",
        length: 0,
        getLine: (y: number) => {
          const text = this.lines[y];
          if (text === undefined) return undefined;
          return {
            length: text.length,
            translateToString: () => text,
            getCell: (x: number) => ({
              getChars: () => text[x] ?? "",
              getWidth: () => 1,
              isFgRGB: () => false,
              isFgPalette: () => false,
              getFgColor: () => 0,
              isBgRGB: () => false,
              isBgPalette: () => false,
              getBgColor: () => 0,
              isBold: () => 0,
              isDim: () => 0,
              isItalic: () => 0,
              isUnderline: () => 0,
              isInverse: () => 0,
              isInvisible: () => 0,
              isStrikethrough: () => 0,
            }),
          };
        },
      },
    };

    constructor(options?: {
      fontSize?: number;
      smoothScrollDuration?: number;
    }) {
      MockTerminal.instances.push(this);
      if (options) this.options = { ...options };
    }
    loadAddon(addon: { activate?(t: unknown): void }): void {
      addon.activate?.(this);
    }
    open(el: unknown): void {
      this.openedIn = el;
      this.element = el as HTMLElement;
      const screen = document.createElement("div");
      screen.className = "xterm-screen";
      this.element.appendChild(screen);
    }
    setLines(lines: string[]): void {
      this.lines = lines;
      this.buffer.active.length = lines.length;
    }
    registerLinkProvider(provider: ILinkProvider): { dispose(): void } {
      this.linkProviders.push(provider);
      return {
        dispose: () => {
          this.linkProviders = this.linkProviders.filter((p) => p !== provider);
        },
      };
    }
    linksAt(bufferLineNumber: number): ILink[] {
      let found: ILink[] = [];
      for (const provider of this.linkProviders) {
        provider.provideLinks(bufferLineNumber, (links) => {
          found = [...found, ...(links ?? [])];
        });
      }
      return found;
    }
    private scrollHandlers = new Set<() => void>();
    onScroll(fn: () => void): { dispose(): void } {
      this.scrollHandlers.add(fn);
      return { dispose: () => this.scrollHandlers.delete(fn) };
    }
    emitScroll(): void {
      for (const fn of this.scrollHandlers) fn();
    }
    onWriteParsed(): { dispose(): void } {
      return { dispose: () => undefined };
    }
    private resizeHandlers = new Set<() => void>();
    onResize(fn: () => void): { dispose(): void } {
      this.resizeHandlers.add(fn);
      return { dispose: () => this.resizeHandlers.delete(fn) };
    }
    resizeCount = 0;
    resize(cols: number, rows: number): void {
      this.cols = cols;
      this.rows = rows;
      this.resizeCount += 1;
      for (const fn of this.resizeHandlers) fn();
    }
    focus(): void {
      this.focusCount += 1;
    }
    /** When set, write callbacks wait for flushWrites, as xterm parses large output asynchronously. */
    deferWrites = false;
    pendingWriteCallbacks: (() => void)[] = [];
    write(d: string, cb?: () => void): void {
      this.written.push(d);
      if (!cb) return;
      if (this.deferWrites) this.pendingWriteCallbacks.push(cb);
      else cb();
    }
    flushWrites(count = this.pendingWriteCallbacks.length): void {
      for (const cb of this.pendingWriteCallbacks.splice(0, count)) cb();
    }
    onData(fn: (d: string) => void): { dispose(): void } {
      this.dataHandler = fn;
      return { dispose: () => undefined };
    }
    onSelectionChange(fn: () => void): { dispose(): void } {
      this.selectionHandler = fn;
      return { dispose: () => undefined };
    }
    parser = {
      registerOscHandler: (): { dispose(): void } => ({
        dispose: () => undefined,
      }),
    };
    onRender(fn: () => void): { dispose(): void } {
      this.renderHandler = fn;
      return {
        dispose: () => {
          this.renderDisposed = true;
          this.renderHandler = null;
        },
      };
    }
    attachCustomKeyEventHandler(fn: (e: KeyboardEvent) => boolean): void {
      this.keyHandler = fn;
    }
    private wheelHandler: ((e: WheelEvent) => boolean) | null = null;
    attachCustomWheelEventHandler(fn: (e: WheelEvent) => boolean): void {
      this.wheelHandler = fn;
    }
    emitWheel(deltaY: number): boolean {
      return (
        this.wheelHandler?.({ deltaY, deltaMode: 0 } as WheelEvent) ?? true
      );
    }
    getSelection(): string {
      return this.selection;
    }
    selectionPosition:
      | { start: { x: number; y: number }; end: { x: number; y: number } }
      | undefined = undefined;
    getSelectionPosition() {
      return this.selectionPosition;
    }
    scrolledLines: number[] = [];
    scrollLines(lines: number): void {
      this.scrolledLines.push(lines);
    }
    scrollToLineArg: number | null = null;
    /** The smooth-scroll setting seen on each scrollToLine. */
    scrollToLineSmoothness: (number | undefined)[] = [];
    scrollToLine(line: number): void {
      this.scrollToLineArg = line;
      this.scrollToLineSmoothness.push(this.options.smoothScrollDuration);
    }
    /** The smooth-scroll setting seen on each scrollToBottom, so the jump can be checked for it. */
    scrollToBottomSmoothness: (number | undefined)[] = [];
    scrollToBottom(): void {
      this.scrollToBottomSmoothness.push(this.options.smoothScrollDuration);
    }
    dispose(): void {
      this.disposed = true;
    }

    emitData(d: string): void {
      this.dataHandler?.(d);
    }
    emitSelectionChange(): void {
      this.selectionHandler?.();
    }
    emitRender(): void {
      this.renderHandler?.();
    }
    emitKey(ev: Partial<KeyboardEvent>): boolean {
      return (
        this.keyHandler?.({
          type: "keydown",
          preventDefault: () => {},
          ...ev,
        } as KeyboardEvent) ?? true
      );
    }
  }
  return { MockTerminal };
});

// Make the behavior where fit() updates term.cols/rows to "values fitted to the available width"
// swappable (reproduces: the first fit is a no-op with unsettled cells -> after onRender it settles and expands).
let fitTarget: { cols: number; rows: number } | null = null;

interface Sizable {
  cols: number;
  rows: number;
}

const { MockWebglAddon } = vi.hoisted(() => {
  class MockWebglAddon {
    static instances = 0;
    static disposedCount = 0;
    static last: MockWebglAddon | null = null;
    disposed = false;
    private lossHandler: (() => void) | null = null;
    constructor() {
      MockWebglAddon.instances += 1;
      MockWebglAddon.last = this;
    }
    activate(): void {}
    onContextLoss(cb: () => void): void {
      this.lossHandler = cb;
    }
    loseContext(): void {
      this.lossHandler?.();
    }
    dispose(): void {
      this.disposed = true;
      MockWebglAddon.disposedCount += 1;
    }
  }
  return { MockWebglAddon };
});

const { MockSearchAddon } = vi.hoisted(() => {
  class MockSearchAddon {
    static instances: MockSearchAddon[] = [];
    findNextCalls: Array<{ term: string; options: unknown }> = [];
    findPreviousCalls: Array<{ term: string; options: unknown }> = [];
    clearCount = 0;
    nextResult = false;
    private resultsHandler:
      | ((r: { resultIndex: number; resultCount: number }) => void)
      | null = null;
    constructor() {
      MockSearchAddon.instances.push(this);
    }
    activate(): void {}
    dispose(): void {}
    findNext(term: string, options?: unknown): boolean {
      this.findNextCalls.push({ term, options });
      return this.nextResult;
    }
    findPrevious(term: string, options?: unknown): boolean {
      this.findPreviousCalls.push({ term, options });
      return this.nextResult;
    }
    clearDecorations(): void {
      this.clearCount += 1;
    }
    onDidChangeResults(
      fn: (r: { resultIndex: number; resultCount: number }) => void,
    ): { dispose(): void } {
      this.resultsHandler = fn;
      return {
        dispose: () => {
          this.resultsHandler = null;
        },
      };
    }
    emitResults(r: { resultIndex: number; resultCount: number }): void {
      this.resultsHandler?.(r);
    }
  }
  return { MockSearchAddon };
});

const programWidth = vi.hoisted(() => ({ wider: false }));
vi.mock("../lib/terminal-wrap-mismatch.js", () => ({
  showsProgramWiderThanView: () => programWidth.wider,
}));
vi.mock("@xterm/xterm", () => ({ Terminal: MockTerminal }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: MockWebglAddon }));
vi.mock("@xterm/addon-search", () => ({ SearchAddon: MockSearchAddon }));
vi.mock("@xterm/addon-unicode11", () => ({
  Unicode11Addon: class {
    activate(): void {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    private term: Sizable | null = null;
    activate(t: Sizable): void {
      this.term = t;
    }
    fit(): void {
      if (fitTarget && this.term) {
        this.term.cols = fitTarget.cols;
        this.term.rows = fitTarget.rows;
      }
    }
    // Unsettled cells (fitTarget=null) return undefined = reproduces the state where the actual size cannot be obtained.
    proposeDimensions(): { cols: number; rows: number } | undefined {
      return fitTarget
        ? { cols: fitTarget.cols, rows: fitTarget.rows }
        : undefined;
    }
  },
}));

function fakeSession() {
  let dataListener: ((d: string) => void) | null = null;
  const session: TerminalViewSession = {
    start(): void {},
    input(): void {},
    resize(): void {},
    notifyWritten(): void {},
    onData(fn: (d: string) => void): () => void {
      dataListener = fn;
      return () => {
        dataListener = null;
      };
    },
  };
  return {
    session,
    emitData(d: string): void {
      dataListener?.(d);
    },
  };
}

describe("TerminalView", () => {
  beforeEach(() => {
    MockTerminal.instances.length = 0;
    MockWebglAddon.instances = 0;
    MockWebglAddon.disposedCount = 0;
    MockWebglAddon.last = null;
    MockSearchAddon.instances.length = 0;
    fitTarget = null;
    programWidth.wider = false;
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("logs a terminal left blank although it was written output", () => {
    vi.useFakeTimers();
    fitTarget = { cols: 80, rows: 24 };
    const report = vi.spyOn(clientLog, "report");
    const f = fakeSession();
    render(<TerminalView session={f.session} cockpitTerminalId="@1" />);
    act(() => f.emitData("hello"));
    act(() => vi.advanceTimersByTime(BLANK_CHECK_MS));
    expect(report).toHaveBeenCalledWith({
      kind: "blank_terminal",
      cockpitTerminalId: "@1",
      cols: 80,
      rows: 24,
      writtenChars: 5,
      replaying: false,
    });
  });

  it("logs the session's opening of a terminal as left when another comes first", () => {
    fitTarget = { cols: 80, rows: 24 };
    const report = vi.spyOn(clientLog, "report");
    const f = fakeSession();
    let listener: OpeningListener | undefined;
    f.session.onOpening = (fn) => {
      listener = fn;
      return () => undefined;
    };
    render(<TerminalView session={f.session} cockpitTerminalId="@1" />);
    const opening = { opId: "op-1", cockpitTerminalId: "@1", since: 0 };
    listener?.begun({ ...opening, cause: "first" });
    listener?.begun({ ...opening, opId: "op-2", cause: "switch" });
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({
        opId: "op-1",
        cause: "first",
        outcome: "left",
      }),
    );
  });

  it("loads the WebGL renderer (avoids the DOM-renderer first-paint race under WKWebView)", () => {
    fitTarget = { cols: 80, rows: 24 };
    const f = fakeSession();
    render(<TerminalView session={f.session} />);
    expect(MockWebglAddon.instances).toBe(1);
  });

  it("starts on the DOM renderer when renderer='dom' (no WebGL addon)", () => {
    fitTarget = { cols: 80, rows: 24 };
    const f = fakeSession();
    render(<TerminalView session={f.session} renderer="dom" />);
    expect(MockWebglAddon.instances).toBe(0);
  });

  it("switches renderer live without rebuilding the terminal (disposes/re-adds WebGL)", () => {
    fitTarget = { cols: 80, rows: 24 };
    const f = fakeSession();
    const { rerender } = render(
      <TerminalView session={f.session} renderer="webgl" />,
    );
    expect(MockWebglAddon.instances).toBe(1);
    expect(MockTerminal.instances.length).toBe(1);

    rerender(<TerminalView session={f.session} renderer="dom" />);
    expect(MockWebglAddon.disposedCount).toBe(1);
    expect(MockTerminal.instances.length).toBe(1); // same terminal, scrollback preserved

    rerender(<TerminalView session={f.session} renderer="webgl" />);
    expect(MockWebglAddon.instances).toBe(2);
    expect(MockTerminal.instances.length).toBe(1);
  });

  it("re-adds the WebGL renderer after a context loss when the terminal is rebuilt", () => {
    fitTarget = { cols: 80, rows: 24 };
    const a = fakeSession();
    const { rerender } = render(
      <TerminalView session={a.session} renderer="webgl" />,
    );
    expect(MockWebglAddon.instances).toBe(1);

    // Context loss disposes the addon (xterm falls back to the DOM renderer).
    MockWebglAddon.last?.loseContext();
    expect(MockWebglAddon.disposedCount).toBe(1);

    // A session switch rebuilds the terminal; renderer is still "webgl", so WebGL is re-added.
    const b = fakeSession();
    rerender(<TerminalView session={b.session} renderer="webgl" />);
    expect(MockWebglAddon.instances).toBe(2);
  });

  it("builds the terminal with the given font size", () => {
    fitTarget = { cols: 80, rows: 24 };
    const f = fakeSession();
    render(<TerminalView session={f.session} fontSize={18} />);
    expect(MockTerminal.instances[0]?.options.fontSize).toBe(18);
  });

  it("applies a later font-size change to the live terminal and re-fits even when the fitted size is unchanged", () => {
    fitTarget = { cols: 80, rows: 24 };
    const f = fakeSession();
    const { rerender } = render(
      <TerminalView session={f.session} fontSize={13} />,
    );
    const term = MockTerminal.instances[0];
    expect(term?.options.fontSize).toBe(13);
    const resizeBefore = term?.resizeCount ?? 0;
    // Keep fitTarget the same: a font change must still trigger a re-fit. This guards that the
    // effect actually calls reassertSize (a swapped fitTarget alone would pass without the call).
    rerender(<TerminalView session={f.session} fontSize={20} />);
    expect(term?.options.fontSize).toBe(20);
    expect(term?.resizeCount).toBe(resizeBefore + 1);
  });

  it("re-fit after a font change tracks the new cell dimensions", () => {
    fitTarget = { cols: 80, rows: 24 };
    const f = fakeSession();
    const { rerender } = render(
      <TerminalView session={f.session} fontSize={13} />,
    );
    const term = MockTerminal.instances[0];
    fitTarget = { cols: 100, rows: 30 };
    rerender(<TerminalView session={f.session} fontSize={20} />);
    expect(term?.cols).toBe(100);
    expect(term?.rows).toBe(30);
  });

  it("opens xterm, writes session data, and notifyWritten for the completed portion", () => {
    const f = fakeSession();
    const start = vi.spyOn(f.session, "start");
    const notify = vi.spyOn(f.session, "notifyWritten");
    fitTarget = { cols: 80, rows: 24 }; // assume measurable at mount time
    render(<TerminalView session={f.session} />);

    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");
    expect(term.openedIn).not.toBeNull();
    expect(start).toHaveBeenCalledWith(80, 24);

    f.emitData("hello");
    expect(term.written).toEqual(["hello"]);
    expect(notify).toHaveBeenCalledWith(5);
  });

  describe("scrolled up to the top of a resumed Claude Session", () => {
    function renderWithHistory(texts: string[]) {
      const history = vi.fn(async () => ({
        items: texts.map((text) => ({ kind: "prompt" as const, text })),
        nextBefore: null,
      }));
      const f = fakeSession();
      fitTarget = { cols: 80, rows: 24 };
      render(
        <TerminalView
          session={f.session}
          cockpitTerminalId="t1"
          historyApi={{ history }}
        />,
      );
      const term = MockTerminal.instances[0];
      if (!term) throw new Error("terminal not created");
      term.setLines(["Claude Code v2.1.0", "", "> latest prompt", ""]);
      return { term, history };
    }

    it("asks for nothing until scrolled up to the top", async () => {
      const { term, history } = renderWithHistory([
        "earlier prompt",
        "latest prompt",
      ]);
      term.buffer.active.viewportY = 3;
      await act(async () => {
        term.emitWheel(-3);
        term.emitWheel(3);
      });
      term.buffer.active.viewportY = 0;
      await act(async () => {
        term.emitWheel(3);
      });
      expect(history).not.toHaveBeenCalled();
      expect(document.querySelector(".conversation-history")).toBeNull();
    });

    const openButton = () => screen.queryByText(/これより前の会話を見る/);

    it("stays in the terminal, offering the earlier conversation, which opens only on a click", async () => {
      const { term } = renderWithHistory(["earlier prompt", "latest prompt"]);
      await act(async () => {
        term.emitWheel(-3);
        term.emitWheel(-3);
      });
      expect(document.querySelector(".conversation-history")).toBeNull();
      act(() => {
        fireEvent.click(openButton() as HTMLElement);
      });
      expect(screen.getByText("earlier prompt")).toBeTruthy();
      expect(screen.queryByText("latest prompt")).toBeNull();
      expect(openButton()).toBeNull();
      act(() => {
        fireEvent.click(screen.getByText("ターミナルに戻る"));
      });
      expect(document.querySelector(".conversation-history")).toBeNull();
    });

    it("offers it without a wheel too, only while at the top", async () => {
      const { term } = renderWithHistory(["earlier prompt", "latest prompt"]);
      term.buffer.active.baseY = 100;
      await act(async () => term.emitScroll());
      expect(openButton()).not.toBeNull();
      term.buffer.active.viewportY = 5;
      await act(async () => term.emitScroll());
      expect(openButton()).toBeNull();
    });

    it("drops the offer of a terminal with no history once output scrolls it, or a full-screen program opens", async () => {
      const { term } = renderWithHistory(["earlier prompt", "latest prompt"]);
      await act(async () => {
        term.emitWheel(-3);
      });
      expect(openButton()).not.toBeNull();
      term.buffer.active.type = "alternate";
      await act(async () => term.emitScroll());
      expect(openButton()).toBeNull();
      term.buffer.active.type = "normal";
      await act(async () => term.emitScroll());
      expect(openButton()).toBeNull();
    });

    it("offers nothing when the terminal already starts at the first prompt", async () => {
      const { term, history } = renderWithHistory(["latest prompt"]);
      await act(async () => {
        term.emitWheel(-3);
      });
      expect(history).toHaveBeenCalled();
      expect(openButton()).toBeNull();
    });
  });

  // A switch replays the incoming terminal's history into a cleared scrollback. The scrolled-up state
  // the shared xterm carries over from the terminal being left would otherwise hold the viewport at
  // the top of that replay (issue #426).
  describe("after the server rebuilds the history", () => {
    function renderTerminal() {
      const f = fakeSession();
      fitTarget = { cols: 80, rows: 24 };
      render(<TerminalView session={f.session} />);
      const term = MockTerminal.instances[0];
      if (!term) throw new Error("terminal not created");
      return { f, term };
    }

    it("leaves the viewport on the latest output", () => {
      const { f, term } = renderTerminal();
      term.buffer.active.baseY = 400;
      f.emitData("\x1b[?1049l\x1b[H\x1b[2J\x1b[3Jreplayed history");
      expect(term.scrollToBottomSmoothness).toHaveLength(1);
    });

    it("does not move the viewport for ordinary output (reading scrolled up is not interrupted)", () => {
      const { f, term } = renderTerminal();
      term.buffer.active.baseY = 400;
      f.emitData("just more output\r\n");
      expect(term.scrollToBottomSmoothness).toHaveLength(0);
    });

    it("skips the smooth scroll, which would still be on its way down as the next output arrives", () => {
      const { f, term } = renderTerminal();
      term.buffer.active.baseY = 400;
      f.emitData("\x1b[3Jreplayed history");
      expect(term.scrollToBottomSmoothness).toEqual([0]);
      expect(term.options.smoothScrollDuration).toBe(
        buildTerminalOptions(DEFAULT_TERMINAL_FONT_SIZE).smoothScrollDuration,
      );
    });

    it("waits out a full-screen program instead of following its every chunk, then catches the normal buffer it hands back", () => {
      const { f, term } = renderTerminal();
      term.buffer.active.type = "alternate";
      f.emitData("\x1b[3J\x1b[?1049hfull-screen program");
      f.emitData("its next frame\r\n");
      expect(term.scrollToBottomSmoothness).toHaveLength(0);

      term.buffer.active.type = "normal";
      term.buffer.active.baseY = 400;
      f.emitData("\x1b[?1049lback at the prompt\r\n");
      expect(term.scrollToBottomSmoothness).toHaveLength(1);
    });

    it("keeps following until the rebuilt terminal has a scrollback to scroll (xterm lets go of the carried-over state only on a scroll that reaches the bottom)", () => {
      const { f, term } = renderTerminal();
      f.emitData("\x1b[3Jtoo short to scroll");
      f.emitData("still nothing to scroll\r\n");
      expect(term.scrollToBottomSmoothness).toHaveLength(2);

      term.buffer.active.baseY = 120;
      f.emitData("output that fills the screen\r\n");
      expect(term.scrollToBottomSmoothness).toHaveLength(3);

      f.emitData("output after the viewport reached the bottom\r\n");
      expect(term.scrollToBottomSmoothness).toHaveLength(3);
    });
  });

  describe("scroll position per Cockpit Terminal", () => {
    const REPLAY = "\x1b[?1049l\x1b[H\x1b[2J\x1b[3Jreplayed history";

    /** The server ends a replay, then redraws the current screen: the terminal is live from then. */
    async function endReplay(
      f: ReturnType<typeof fakeSession>,
      cockpitTerminalId: string,
    ): Promise<void> {
      await act(async () => {
        f.emitData(`\x1b]7790;end;${cockpitTerminalId}\x07`);
      });
      await act(async () => {
        f.emitData("redrawn screen");
      });
    }

    function renderTerminal(cockpitTerminalId: string | null) {
      const f = fakeSession();
      fitTarget = { cols: 80, rows: 24 };
      const view = render(
        <TerminalView
          session={f.session}
          cockpitTerminalId={cockpitTerminalId}
        />,
      );
      const term = MockTerminal.instances[0];
      if (!term) throw new Error("terminal not created");
      const switchTo = (id: string | null): void =>
        view.rerender(
          <TerminalView session={f.session} cockpitTerminalId={id} />,
        );
      f.emitData(REPLAY);
      term.scrollToBottomSmoothness.length = 0;
      return { f, term, switchTo };
    }

    function leaveAt(
      term: InstanceType<typeof MockTerminal>,
      viewportY: number,
      baseY: number,
    ): void {
      term.buffer.active.viewportY = viewportY;
      term.buffer.active.baseY = baseY;
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it("brings a terminal scrolled back into its history back to the same line on return", () => {
      const { f, term, switchTo } = renderTerminal("a");
      leaveAt(term, 120, 400);
      switchTo("b");
      leaveAt(term, 0, 0);
      f.emitData(REPLAY);

      leaveAt(term, 300, 300);
      switchTo("a");
      leaveAt(term, 0, 400);
      f.emitData(REPLAY);

      expect(term.scrollToLineArg).toBe(120);
      expect(term.scrollToLineSmoothness).toEqual([0]);
      const followsBeforeLater = term.scrollToBottomSmoothness.length;
      f.emitData("later output\r\n");
      expect(term.scrollToBottomSmoothness).toHaveLength(followsBeforeLater);
    });

    it("lets go of the line to return to once the past-screen tag jumps to the latest output", () => {
      const { f, term, switchTo } = renderTerminal("a");
      leaveAt(term, 120, 400);
      switchTo("b");
      leaveAt(term, 0, 0);
      f.emitData(REPLAY);

      leaveAt(term, 300, 300);
      switchTo("a");
      const tag = document.querySelector<HTMLButtonElement>(".past-screen-tag");
      if (!tag) throw new Error("tag not shown");
      fireEvent.pointerDown(tag);
      fireEvent.mouseDown(tag);
      fireEvent.click(tag);
      leaveAt(term, 0, 400);
      f.emitData(REPLAY);

      expect(term.scrollToLineArg).toBeNull();
      expect(term.scrollToBottomSmoothness.at(-1)).toBe(0);
    });

    it("waits for the replay to reach past the remembered line before scrolling back", () => {
      const { f, term, switchTo } = renderTerminal("a");
      leaveAt(term, 120, 400);
      switchTo("b");
      switchTo("a");

      leaveAt(term, 0, 60);
      f.emitData(REPLAY);
      expect(term.scrollToLineArg).toBeNull();

      leaveAt(term, 0, 400);
      f.emitData("rest of the history\r\n");
      expect(term.scrollToLineArg).toBe(120);
    });

    it("remembers each terminal's own line", async () => {
      const { f, term, switchTo } = renderTerminal("a");
      leaveAt(term, 120, 400);
      switchTo("b");
      leaveAt(term, 0, 400);
      f.emitData(REPLAY);
      await endReplay(f, "b");
      leaveAt(term, 50, 400);
      switchTo("a");
      leaveAt(term, 0, 400);
      f.emitData(REPLAY);
      expect(term.scrollToLineArg).toBe(120);

      leaveAt(term, 120, 400);
      switchTo("b");
      leaveAt(term, 0, 400);
      f.emitData(REPLAY);
      expect(term.scrollToLineArg).toBe(50);
    });

    it("keeps a terminal's line through the end of another terminal's replay arriving first", async () => {
      const { f, term, switchTo } = renderTerminal("a");
      leaveAt(term, 400, 400);
      switchTo("b");
      switchTo("a");
      leaveAt(term, 0, 100);
      await act(async () => {
        f.emitData(`${REPLAY}\x1b]7790;end;b\x07`);
      });
      leaveAt(term, 0, 500);
      f.emitData(REPLAY);
      expect(term.scrollToLineArg).toBe(400);
    });

    it("remembers where the viewer scrolled to right after being brought back", async () => {
      const { f, term, switchTo } = renderTerminal("a");
      leaveAt(term, 120, 400);
      switchTo("b");
      switchTo("a");
      leaveAt(term, 0, 400);
      f.emitData(REPLAY);
      expect(term.scrollToLineArg).toBe(120);
      await endReplay(f, "a");
      act(() => term.emitData("x"));

      leaveAt(term, 400, 400);
      switchTo("b");
      switchTo("a");
      term.scrollToLineArg = null;
      leaveAt(term, 0, 400);
      f.emitData(REPLAY);
      expect(term.scrollToLineArg).not.toBe(120);
    });

    it("keeps following the latest output for a terminal left at the bottom", () => {
      const { f, term, switchTo } = renderTerminal("a");
      leaveAt(term, 400, 400);
      switchTo("b");
      switchTo("a");
      leaveAt(term, 0, 400);
      f.emitData(REPLAY);
      expect(term.scrollToLineArg).toBeNull();
      expect(term.scrollToBottomSmoothness).toHaveLength(1);
    });

    it("follows the latest output on a re-attach without a switch", () => {
      const { f, term } = renderTerminal("a");
      leaveAt(term, 120, 400);
      f.emitData(REPLAY);
      expect(term.scrollToLineArg).toBeNull();
      expect(term.scrollToBottomSmoothness).toHaveLength(1);
    });

    it("does not carry a terminal's line over to the next one switched to while its replay is still short of it", () => {
      const { f, term, switchTo } = renderTerminal("a");
      leaveAt(term, 120, 400);
      switchTo("b");
      switchTo("a");
      leaveAt(term, 60, 60);
      f.emitData(REPLAY);

      switchTo("c");
      leaveAt(term, 0, 400);
      f.emitData(REPLAY);
      expect(term.scrollToLineArg).toBeNull();
    });

    it("keeps the line of a terminal left before its replay reached it", () => {
      const { f, term, switchTo } = renderTerminal("a");
      leaveAt(term, 120, 400);
      switchTo("b");
      switchTo("a");
      leaveAt(term, 60, 60);
      f.emitData(REPLAY);

      switchTo("c");
      switchTo("a");
      leaveAt(term, 0, 400);
      f.emitData(REPLAY);
      expect(term.scrollToLineArg).toBe(120);
    });

    it("does not take the screen of a terminal passed through before its replay arrived as its position", () => {
      const { f, term, switchTo } = renderTerminal("a");
      leaveAt(term, 120, 400);
      switchTo("b");
      switchTo("c");
      leaveAt(term, 0, 400);
      f.emitData(REPLAY);

      leaveAt(term, 400, 400);
      switchTo("b");
      leaveAt(term, 0, 400);
      f.emitData(REPLAY);
      expect(term.scrollToLineArg).toBeNull();
    });

    it("restores against the switched-to replay, not the left terminal's output still being parsed", () => {
      const { f, term, switchTo } = renderTerminal("a");
      leaveAt(term, 120, 400);
      switchTo("b");
      f.emitData(REPLAY);
      leaveAt(term, 400, 400);

      term.deferWrites = true;
      f.emitData("b's last output\r\n");
      switchTo("a");
      f.emitData(REPLAY);
      term.flushWrites(1);
      expect(term.scrollToLineArg).toBeNull();

      leaveAt(term, 0, 400);
      term.flushWrites();
      expect(term.scrollToLineArg).toBe(120);
    });

    it("does not restore on a later clear after coming back from another tab, which replays nothing", () => {
      const { f, term, switchTo } = renderTerminal("a");
      leaveAt(term, 120, 400);
      switchTo(null);
      switchTo("a");
      leaveAt(term, 400, 400);
      f.emitData("\x1b[H\x1b[2J\x1b[3J");
      expect(term.scrollToLineArg).toBeNull();
    });

    it("gives up when the switched-to terminal's replay never arrives", () => {
      vi.useFakeTimers();
      const { f, term, switchTo } = renderTerminal("a");
      leaveAt(term, 120, 400);
      switchTo("b");
      switchTo("a");

      vi.advanceTimersByTime(SCROLL_RESTORE_WINDOW_MS);
      leaveAt(term, 0, 400);
      f.emitData("\x1b[H\x1b[2J\x1b[3J");
      expect(term.scrollToLineArg).toBeNull();
    });

    it("gives up on a history that no longer reaches the line, instead of jumping up later", () => {
      vi.useFakeTimers();
      const { f, term, switchTo } = renderTerminal("a");
      leaveAt(term, 120, 400);
      switchTo("b");
      switchTo("a");
      leaveAt(term, 0, 60);
      f.emitData(REPLAY);

      vi.advanceTimersByTime(SCROLL_RESTORE_WINDOW_MS);
      leaveAt(term, 400, 400);
      f.emitData("live output long after the switch\r\n");
      expect(term.scrollToLineArg).toBeNull();
    });
  });

  describe("the last screen of the Cockpit Terminal switched to", () => {
    const RESTORE = "\x1b[?1049l\x1b[H\x1b[2J\x1b[3J";
    const end = (id: string): string => `\x1b]7790;end;${id}\x07`;

    function renderSwitching(onSlowLoad?: (id: string | null) => void) {
      const f = fakeSession();
      fitTarget = { cols: 80, rows: 24 };
      const view = render(
        <TerminalView
          session={f.session}
          cockpitTerminalId="a"
          onSlowLoad={onSlowLoad}
        />,
      );
      const term = MockTerminal.instances[0];
      if (!term) throw new Error("terminal not created");
      const switchTo = (id: string): void =>
        view.rerender(
          <TerminalView
            session={f.session}
            cockpitTerminalId={id}
            onSlowLoad={onSlowLoad}
          />,
        );
      const replay = async (id: string, history: string[]): Promise<void> => {
        await act(async () => {
          f.emitData(`${RESTORE}${history.join("\r\n")}${end(id)}`);
        });
        term.setLines(history);
        await act(async () => {
          f.emitData("redrawn screen");
        });
      };
      const preview = () => {
        const p = MockTerminal.instances[1];
        if (!p) throw new Error("preview not created");
        return p;
      };
      const shown = (): boolean =>
        document
          .querySelector(".terminal-preview")
          ?.getAttribute("data-shown") === "true";
      const stack = (): Element => {
        const el = document.querySelector(".terminal-stack");
        if (!el) throw new Error("no stack");
        return el;
      };
      return { f, term, switchTo, replay, preview, shown, stack };
    }

    /** a is shown live, then b is switched to and shown live, leaving a's screen cached. */
    async function leaveAForB(onSlowLoad?: (id: string | null) => void) {
      const t = renderSwitching(onSlowLoad);
      await t.replay("a", ["a$ ls", "notes.md"]);
      t.switchTo("b");
      await t.replay("b", ["b$ make"]);
      return t;
    }

    it("shows a terminal's last screen the moment it is switched back to", async () => {
      const { switchTo, preview, shown } = await leaveAForB();
      expect(shown()).toBe(false);

      switchTo("a");
      expect(shown()).toBe(true);
      expect(preview().written.at(-1)).toContain("a$ ls");
      expect(preview().written.at(-1)).toContain("notes.md");
    });

    it("draws a last screen at the size it was shown at, so a resize meanwhile does not wrap its rows", async () => {
      const { term, switchTo, preview } = await leaveAForB();
      term.resize(60, 20);
      switchTo("a");
      expect([preview().cols, preview().rows]).toEqual([80, 24]);
    });

    it("lets the cached screen fall back to the DOM renderer when its WebGL context is lost", async () => {
      await leaveAForB();
      const previewWebgl = MockWebglAddon.last;
      expect(MockWebglAddon.instances).toBe(2);
      previewWebgl?.loseContext();
      expect(previewWebgl?.disposed).toBe(true);
    });

    it("does not let a replay that ended before a quick switch back count for the one arriving after it", async () => {
      const { f, term, switchTo, shown } = await leaveAForB();
      vi.useFakeTimers();
      switchTo("a");
      await act(async () => {
        f.emitData(`${RESTORE}a$ ls${end("a")}`);
      });
      switchTo("b");
      switchTo("a");
      await act(async () => {
        f.emitData(`${RESTORE}b$ make`);
      });
      await act(async () => {
        f.emitData("more of b");
      });
      act(() => term.emitData("x"));
      await act(async () => {
        vi.advanceTimersByTime(150);
      });
      expect(shown()).toBe(true);
    });

    it("waits when switched back while the other terminal's replay has arrived but is not yet written", async () => {
      const { f, term, switchTo, replay, shown } = await leaveAForB();
      term.deferWrites = true;
      switchTo("a");
      act(() => f.emitData(`${RESTORE}a$ ls`));
      switchTo("b");
      act(() => term.emitData("x"));
      expect(shown()).toBe(true);
      term.deferWrites = false;
      await act(async () => {
        term.flushWrites();
      });
      await replay("b", ["b$ make"]);
      expect(shown()).toBe(false);
    });

    it("keeps one cached screen up until the next one switched to is drawn", async () => {
      const { switchTo, preview, shown } = await leaveAForB();
      switchTo("a");
      preview().deferWrites = true;
      switchTo("c");
      expect(shown()).toBe(true);
      act(() => preview().flushWrites());
      expect(shown()).toBe(true);
    });

    it("covers the left terminal with a blank screen for one never shown before, until it is live", async () => {
      const { switchTo, replay, shown, preview } = await leaveAForB();
      switchTo("c");
      expect(shown()).toBe(true);
      expect(preview().written.at(-1)).not.toContain("b$ make");
      await replay("c", ["c$"]);
      expect(shown()).toBe(false);
    });

    const currentScreen = (id: string, text: string): string =>
      `${RESTORE}\x1b]7790;screen;80;24;${id};${btoa(text)}\x07`;

    it("replaces the last screen with the current one the server sends ahead of the replay", async () => {
      const { f, switchTo, preview, shown } = await leaveAForB();
      switchTo("a");
      await act(async () => {
        f.emitData(currentScreen("a", "a$ written while away"));
      });
      expect(shown()).toBe(true);
      expect(preview().written.at(-1)).toContain("a$ written while away");
    });

    it("hands the current screen over to the live terminal once the history is rebuilt, without the viewer acting", async () => {
      const { f, switchTo, replay, shown } = await leaveAForB();
      switchTo("a");
      await act(async () => {
        f.emitData(currentScreen("a", "a$ now"));
      });
      await replay("a", ["a$ ls", "notes.md", "a$ now"]);
      expect(shown()).toBe(false);
    });

    it.each([
      ["shorter", 23, "\n".repeat(23)],
      ["taller", 30, ""],
    ])(
      "keeps the last row of a current screen %s than the terminal at its bottom, as the terminal will",
      async (_, serverRows, roomAbove) => {
        const { f, switchTo, preview } = await leaveAForB();
        switchTo("a");
        await act(async () => {
          f.emitData(
            `${RESTORE}\x1b]7790;screen;80;${serverRows};a;${btoa("a$ now")}\x07`,
          );
        });
        expect([preview().cols, preview().rows]).toEqual([80, 24]);
        const writes = preview().written.join("");
        expect(writes).toContain(`${roomAbove}a$ now`);
        expect(writes).toContain(`\x1b[${serverRows};1H`);
      },
    );

    const tallerScreen = (id: string, text: string): string =>
      `${RESTORE}\x1b]7790;screen;80;30;${id};${btoa(text)}\x07`;

    it("does not finish an older paint of the cover over a newer one", async () => {
      const { f, switchTo, preview } = await leaveAForB();
      switchTo("a");
      preview().deferWrites = true;
      await act(async () => {
        f.emitData(tallerScreen("a", "a$ now"));
      });
      switchTo("b");
      const paintedB = preview().written.length;
      await act(async () => {
        preview().flushWrites();
      });
      await act(async () => {
        preview().flushWrites();
      });
      expect(preview().written.slice(paintedB)).not.toContain("\x1b[30;1H");
    });

    it("drops the past tag when a current screen overtakes the paint of a terminal not scrolled back", async () => {
      const t = renderSwitching();
      await t.replay("a", ["a$ ls", "notes.md"]);
      t.switchTo("b");
      await t.replay("b", ["b$ make"]);
      t.term.buffer.active.viewportY = 0;
      t.term.buffer.active.baseY = 1;
      t.switchTo("a");
      await t.replay("a", ["a$ ls", "notes.md"]);
      t.switchTo("b");
      expect(document.querySelector(".past-screen")).not.toBeNull();
      t.term.buffer.active.viewportY = t.term.buffer.active.baseY;
      await t.replay("b", ["b$ make"]);
      t.preview().deferWrites = true;
      t.switchTo("a");
      await act(async () => {
        t.f.emitData(currentScreen("a", "a$ now"));
      });
      for (let i = 0; i < 3; i++) {
        await act(async () => {
          t.preview().flushWrites();
        });
      }
      expect(document.querySelector(".past-screen")).toBeNull();
    });

    it("shows keys typed while the current screen is being fitted after it, where the cursor ends", async () => {
      const { f, term, switchTo, preview } = await leaveAForB();
      switchTo("a");
      preview().deferWrites = true;
      await act(async () => {
        f.emitData(tallerScreen("a", "a$ "));
      });
      act(() => term.emitData("x"));
      for (let i = 0; i < 3; i++) {
        await act(async () => {
          preview().flushWrites();
        });
      }
      expect(preview().written.at(-1)).toBe("\x1b[2mx\x1b[22m");
    });

    it("does not take the current screen of another terminal", async () => {
      const { f, switchTo, replay, preview, shown } = await leaveAForB();
      switchTo("a");
      await act(async () => {
        f.emitData(currentScreen("b", "b$ elsewhere"));
      });
      expect(preview().written.at(-1)).not.toContain("b$ elsewhere");
      await replay("a", ["a$ ls", "notes.md"]);
      expect(shown()).toBe(true);
    });

    it("keeps a screen left scrolled back into its history, marked as past", async () => {
      const t = renderSwitching();
      await t.replay("a", ["a$ ls", "notes.md"]);
      t.term.buffer.active.viewportY = 0;
      t.term.buffer.active.baseY = 1;
      t.switchTo("b");
      await t.replay("b", ["b$ make"]);
      t.term.buffer.active.viewportY = t.term.buffer.active.baseY;
      t.switchTo("a");
      const cached = t.preview().written.at(-1);
      expect(document.querySelector(".past-screen")).not.toBeNull();
      expect(document.querySelector(".terminal-edge-fade")).toBeNull();

      await act(async () => {
        t.f.emitData(currentScreen("a", "a$ now"));
      });
      expect(t.preview().written.at(-1)).toBe(cached);
      expect(document.querySelector(".past-screen")).not.toBeNull();
    });

    it("hands a screen left scrolled back over to the latest output when its tag is pressed", async () => {
      const t = renderSwitching();
      await t.replay("a", ["a$ ls", "notes.md"]);
      t.term.buffer.active.viewportY = 0;
      t.term.buffer.active.baseY = 1;
      t.switchTo("b");
      await t.replay("b", ["b$ make"]);
      t.term.buffer.active.viewportY = t.term.buffer.active.baseY;
      t.switchTo("a");
      const tag = document.querySelector<HTMLButtonElement>(".past-screen-tag");
      if (!tag) throw new Error("tag not shown");
      fireEvent.pointerDown(tag);
      fireEvent.click(tag);
      await t.replay("a", ["a$ ls", "notes.md"]);
      expect(t.shown()).toBe(false);
    });

    it("marks a screen left scrolled back only once it is drawn over the previous cover", async () => {
      const t = renderSwitching();
      await t.replay("a", ["a$ ls", "notes.md"]);
      t.term.buffer.active.viewportY = 0;
      t.term.buffer.active.baseY = 1;
      t.switchTo("b");
      await t.replay("b", ["b$ make"]);
      t.term.buffer.active.viewportY = t.term.buffer.active.baseY;
      t.switchTo("c");
      expect(t.shown()).toBe(true);
      t.preview().deferWrites = true;
      t.switchTo("a");
      expect(document.querySelector(".past-screen")).toBeNull();
      act(() => t.preview().flushWrites());
      expect(document.querySelector(".past-screen")).not.toBeNull();
    });

    it("does not mark a cached screen left at the latest output", async () => {
      const { switchTo, shown } = await leaveAForB();
      switchTo("a");
      expect(shown()).toBe(true);
      expect(document.querySelector(".past-screen")).toBeNull();
    });

    it("keeps the last screen once the history is rebuilt, until the viewer acts", async () => {
      const { switchTo, replay, shown } = await leaveAForB();
      switchTo("a");
      await replay("a", ["a$ ls", "notes.md", "new output"]);
      expect(shown()).toBe(true);
    });

    it("sends typed keys at once and draws them dimmed on the last screen until it hands over", async () => {
      const { f, term, switchTo, replay, preview, shown } = await leaveAForB();
      const input = vi.spyOn(f.session, "input");
      switchTo("a");

      act(() => term.emitData("x"));
      expect(input).toHaveBeenCalledWith("x");
      expect(preview().written.at(-1)).toBe("\x1b[2mx\x1b[22m");
      expect(shown()).toBe(true);

      await replay("a", ["a$ ls", "notes.md"]);
      expect(shown()).toBe(false);
    });

    it("keeps keys typed on the last screen when the current screen replaces it", async () => {
      const { f, term, switchTo, preview } = await leaveAForB();
      switchTo("a");
      act(() => term.emitData("x"));
      await act(async () => {
        f.emitData(currentScreen("a", "a$ "));
      });
      const painted = preview().written.at(-1) ?? "";
      expect(painted).toContain("a$ ");
      expect(painted.endsWith("\x1b[2mx\x1b[22m")).toBe(true);
    });

    it("hands a wheel turn on the last screen over to the live terminal", async () => {
      const { term, switchTo, replay, shown, stack } = await leaveAForB();
      switchTo("a");
      await replay("a", ["a$ ls", "notes.md"]);

      act(() => {
        fireEvent.wheel(stack(), { deltaY: -3, deltaMode: 1 });
      });
      expect(shown()).toBe(false);
      expect(term.scrolledLines).toEqual([-3]);
    });

    it("does not hand over on the end of another terminal's replay", async () => {
      const { term, switchTo, replay, shown } = await leaveAForB();
      switchTo("a");
      act(() => term.emitData("x"));
      await replay("b", ["b$ make"]);
      expect(shown()).toBe(true);
    });

    it("does not show a terminal switched to while the one before it was finishing its replay", async () => {
      const { f, switchTo, shown } = await leaveAForB();
      vi.useFakeTimers();
      switchTo("a");
      await act(async () => {
        f.emitData(`${RESTORE}a$ ls${end("a")}`);
      });
      switchTo("c");
      await act(async () => {
        vi.advanceTimersByTime(150);
      });
      expect(shown()).toBe(true);
    });

    it("hands over at once when switched back before the other terminal's replay arrived", async () => {
      const { term, switchTo, shown } = await leaveAForB();
      switchTo("a");
      switchTo("b");
      act(() => term.emitData("x"));
      expect(shown()).toBe(false);
    });

    it("waits for the switched-back terminal's own replay when the other one's arrives meanwhile", async () => {
      const { f, term, switchTo, replay, shown } = await leaveAForB();
      switchTo("a");
      switchTo("b");
      await act(async () => {
        f.emitData(`${RESTORE}a$ ls${end("a")}`);
      });
      act(() => term.emitData("x"));
      expect(shown()).toBe(true);
      await replay("b", ["b$ make"]);
      expect(shown()).toBe(false);
    });

    it("tells how long the wait has been only past 200ms, and marks the tab while it lasts", async () => {
      const onSlowLoad = vi.fn();
      const { term, switchTo, replay } = await leaveAForB(onSlowLoad);
      vi.useFakeTimers();
      switchTo("a");
      act(() => term.emitData("x"));

      act(() => vi.advanceTimersByTime(199));
      expect(screen.queryByRole("status")).toBeNull();
      expect(onSlowLoad).not.toHaveBeenCalledWith("a");

      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByRole("status").textContent).toContain("接続中…");
      expect(screen.getByRole("status").textContent).toContain("0.2s");
      expect(onSlowLoad).toHaveBeenLastCalledWith("a");

      await replay("a", ["a$ ls"]);
      act(() => vi.advanceTimersByTime(200));
      expect(screen.queryByRole("status")).toBeNull();
      expect(onSlowLoad).toHaveBeenLastCalledWith(null);
    });

    it("holds the live terminal back for as long as its replay takes, saying past 5s that it may take longer", async () => {
      const { f, term, switchTo, replay, shown } = await leaveAForB();
      const input = vi.spyOn(f.session, "input");
      vi.useFakeTimers();
      switchTo("a");
      act(() => term.emitData("x"));
      const status = (): string => screen.getByRole("status").textContent ?? "";

      act(() => vi.advanceTimersByTime(4900));
      expect(status()).not.toContain("時間がかかっています");
      act(() => vi.advanceTimersByTime(200));
      expect(status()).toContain("時間がかかっています");

      act(() => vi.advanceTimersByTime(60_000));
      expect(shown()).toBe(true);
      input.mockClear();
      act(() => term.emitData("y"));
      expect(input).not.toHaveBeenCalled();

      await replay("a", ["a$ ls"]);
      act(() => vi.advanceTimersByTime(200));
      expect(shown()).toBe(false);
      expect(screen.queryByRole("status")).toBeNull();
    });

    describe("while a replay is being written", () => {
      const hidden = (): boolean =>
        document
          .querySelector(".terminal-view")
          ?.hasAttribute("data-replaying") ?? false;

      /** A replay of a, received whole and not yet written. */
      async function replaying() {
        const t = renderSwitching();
        vi.useFakeTimers();
        t.term.deferWrites = true;
        await act(async () => {
          t.f.emitData(`${currentScreen("a", "a$ now")}history`);
        });
        return t;
      }
      type Replaying = Awaited<ReturnType<typeof replaying>>;
      const finish = async ({ f, term }: Replaying): Promise<void> => {
        await act(async () => {
          f.emitData(end("a"));
        });
        for (let i = 0; i < 4; i++) {
          await act(async () => {
            term.flushWrites();
          });
        }
      };

      it("draws nothing of it, showing the terminal's current screen instead", async () => {
        const t = await replaying();
        expect(hidden()).toBe(true);
        expect(t.shown()).toBe(true);
        expect(t.preview().written.at(-1)).toContain("a$ now");

        await finish(t);
        expect(hidden()).toBe(false);
        act(() => vi.advanceTimersByTime(200));
        expect(t.shown()).toBe(false);
      });

      it("logs the opening once the terminal is shown", async () => {
        const report = vi.spyOn(clientLog, "report");
        const t = await replaying();
        expect(report).not.toHaveBeenCalled();
        await finish(t);
        act(() => vi.advanceTimersByTime(200));
        expect(report.mock.calls).toEqual([
          [
            expect.objectContaining({
              kind: "operation",
              cockpitTerminalId: "a",
              cause: "history_replaced",
              outcome: "shown",
            }),
          ],
        ]);
      });

      it("takes no typing once the wait is on screen", async () => {
        const t = await replaying();
        const input = vi.spyOn(t.f.session, "input");
        act(() => vi.advanceTimersByTime(300));
        act(() => t.term.emitData("x"));
        expect(input).not.toHaveBeenCalled();
      });

      it("resizes once, after it, when the view was resized meanwhile", async () => {
        const t = await replaying();
        const resize = vi.spyOn(t.f.session, "resize");
        for (const cols of [100, 110, 120]) {
          fitTarget = { cols, rows: 30 };
          act(() => void window.dispatchEvent(new Event("resize")));
        }
        act(() => vi.advanceTimersByTime(1000));
        expect(resize).not.toHaveBeenCalled();

        await finish(t);
        const before = t.term.resizeCount;
        expect([t.term.cols, t.term.rows]).toEqual([80, 24]);
        act(() => vi.advanceTimersByTime(300));
        expect(resize.mock.calls).toEqual([[120, 30]]);
        expect([t.term.cols, t.term.rows]).toEqual([120, 30]);
        expect(t.term.resizeCount).toBe(before + 1);
      });

      it("waits for a resize still under way as it ends", async () => {
        const t = await replaying();
        const resize = vi.spyOn(t.f.session, "resize");
        fitTarget = { cols: 100, rows: 30 };
        act(() => void window.dispatchEvent(new Event("resize")));
        await finish(t);
        for (const cols of [110, 120]) {
          act(() => vi.advanceTimersByTime(100));
          fitTarget = { cols, rows: 30 };
          act(() => void window.dispatchEvent(new Event("resize")));
        }
        act(() => vi.advanceTimersByTime(300));
        expect(resize.mock.calls).toEqual([[120, 30]]);
      });

      it("stays hidden when the connection is lost, until the replay after the reconnect is over", async () => {
        const t = await replaying();
        await act(async () => {
          t.f.emitData(`${currentScreen("a", "a$ later")}history`);
        });
        act(() => vi.advanceTimersByTime(60_000));
        expect(hidden()).toBe(true);
        expect(t.shown()).toBe(true);

        await finish(t);
        act(() => vi.advanceTimersByTime(200));
        expect(hidden()).toBe(false);
        expect(t.shown()).toBe(false);
      });

      it("is handed over only once drawn again, on the latest output", async () => {
        vi.stubGlobal("IntersectionObserver", class {});
        const t = await replaying();
        t.term.buffer.active.baseY = 10;
        await finish(t);
        act(() => vi.advanceTimersByTime(400));
        expect(t.shown()).toBe(true);

        const scrolledBefore = t.term.scrollToBottomSmoothness.length;
        act(() => t.term.emitRender());
        expect(t.term.scrollToBottomSmoothness.length).toBe(scrolledBefore + 1);
        expect(t.shown()).toBe(false);
      });

      it("is handed over although never drawn, as with the window out of view", async () => {
        vi.stubGlobal("IntersectionObserver", class {});
        const t = await replaying();
        await finish(t);
        act(() => vi.advanceTimersByTime(600));
        expect(t.shown()).toBe(false);
      });

      it("stays hidden past the end of one when another is already arriving", async () => {
        const t = await replaying();
        await act(async () => {
          t.f.emitData(`${end("a")}${currentScreen("a", "a$ later")}history`);
        });
        for (let i = 0; i < 4; i++) {
          await act(async () => {
            t.term.flushWrites();
          });
        }
        act(() => vi.advanceTimersByTime(1000));
        expect(hidden()).toBe(true);
        expect(t.shown()).toBe(true);
        await finish(t);
        act(() => vi.advanceTimersByTime(200));
        expect(t.shown()).toBe(false);
      });

      it("keeps the size it is replayed at when the same terminal is selected again", async () => {
        const f = fakeSession();
        fitTarget = { cols: 80, rows: 24 };
        const view = (nonce: number) => (
          <TerminalView
            session={f.session}
            cockpitTerminalId="a"
            resizeNonce={nonce}
          />
        );
        const { rerender } = render(view(0));
        await act(async () => {
          f.emitData(`${currentScreen("a", "a$")}\x1b]7790;size;60;20\x07old`);
        });
        const term = MockTerminal.instances[0];
        expect([term?.cols, term?.rows]).toEqual([60, 20]);
        rerender(view(1));
        expect([term?.cols, term?.rows]).toEqual([60, 20]);
      });

      it("covers it when the terminal comes into view meanwhile, timing the wait from then", async () => {
        const f = fakeSession();
        fitTarget = { cols: 80, rows: 24 };
        const view = (active: boolean) => (
          <TerminalView
            session={f.session}
            cockpitTerminalId="a"
            active={active}
          />
        );
        const { rerender } = render(view(false));
        vi.useFakeTimers();
        await act(async () => {
          f.emitData(`${currentScreen("a", "a$")}history`);
        });
        expect(screen.queryByRole("status")).toBeNull();
        rerender(view(true));
        act(() => vi.advanceTimersByTime(300));
        expect(screen.getByRole("status").textContent).toContain("接続中…");

        rerender(view(false));
        act(() => vi.advanceTimersByTime(600_000));
        rerender(view(true));
        act(() => vi.advanceTimersByTime(300));
        expect(screen.getByRole("status").textContent).toContain("0.3s");
      });

      it("covers a terminal on screen that is replayed again, as after a reconnect", async () => {
        const t = renderSwitching();
        await t.replay("a", ["a$ ls"]);
        expect(t.shown()).toBe(false);
        await act(async () => {
          t.f.emitData(currentScreen("a", "a$ now"));
        });
        expect(t.shown()).toBe(true);
        await t.replay("a", ["a$ ls", "a$ now"]);
        expect(t.shown()).toBe(false);
        expect(hidden()).toBe(false);
      });
    });
  });

  it("enables the Unicode11 width table for CJK widths (activeVersion=11)", () => {
    const f = fakeSession();
    render(<TerminalView session={f.session} />);
    expect(MockTerminal.instances[0]?.unicode.activeVersion).toBe("11");
  });

  it("key input (term.onData) flows to session.input", () => {
    const f = fakeSession();
    const input = vi.spyOn(f.session, "input");
    render(<TerminalView session={f.session} />);
    MockTerminal.instances[0]?.emitData("ls\r");
    expect(input).toHaveBeenCalledWith("ls\r");
  });

  it("Shift+Enter sends a newline (meta-return \\x1b\\r) and does not submit", () => {
    const f = fakeSession();
    const input = vi.spyOn(f.session, "input");
    render(<TerminalView session={f.session} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");

    const handled = term.emitKey({ key: "Enter", shiftKey: true });
    expect(input).toHaveBeenCalledWith("\x1b\r");
    expect(handled).toBe(false);
  });

  it("Cmd+Right sends end-of-line (Ctrl-E \\x05) and suppresses the xterm default", () => {
    const f = fakeSession();
    const input = vi.spyOn(f.session, "input");
    render(<TerminalView session={f.session} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");

    const handled = term.emitKey({ key: "ArrowRight", metaKey: true });
    expect(input).toHaveBeenCalledWith("\x05");
    expect(handled).toBe(false);
  });

  it("Cmd+Left sends start-of-line (Ctrl-A \\x01) and suppresses the xterm default", () => {
    const f = fakeSession();
    const input = vi.spyOn(f.session, "input");
    render(<TerminalView session={f.session} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");

    const handled = term.emitKey({ key: "ArrowLeft", metaKey: true });
    expect(input).toHaveBeenCalledWith("\x01");
    expect(handled).toBe(false);
  });

  it("Cmd+C on a multi-line selection opens the clipboard-edit modal and suppresses the default", () => {
    const f = fakeSession();
    render(<TerminalView session={f.session} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");
    term.selection = "claude \\\n  --flag";
    let handled = true;
    act(() => {
      handled = term.emitKey({ key: "c", metaKey: true });
    });
    expect(handled).toBe(false);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(document.querySelector(".clip-edit-cm .cm-editor")).toBeTruthy();
  });

  it("Cmd+C on a single-line selection opens the modal too", () => {
    const f = fakeSession();
    render(<TerminalView session={f.session} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");
    term.selection = "claude --flag";
    let handled = true;
    act(() => {
      handled = term.emitKey({ key: "c", metaKey: true });
    });
    expect(handled).toBe(false);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("Cmd+C with nothing selected does not open the modal", () => {
    const f = fakeSession();
    render(<TerminalView session={f.session} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");
    term.selection = "";
    let handled = false;
    act(() => {
      handled = term.emitKey({ key: "c", metaKey: true });
    });
    expect(handled).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Ctrl+C is never intercepted (stays SIGINT to the pty)", () => {
    const f = fakeSession();
    render(<TerminalView session={f.session} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");
    term.selection = "a\nb";
    let handled = false;
    act(() => {
      handled = term.emitKey({ key: "c", ctrlKey: true });
    });
    expect(handled).toBe(true);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  describe("double Ctrl+C / Ctrl+D with a running Claude Session", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    function renderClaudeTerminal(claudeTerminalId: string | null = "A") {
      const f = fakeSession();
      const input = vi.spyOn(f.session, "input");
      const view = render(
        <TerminalView
          session={f.session}
          claudeTerminalId={claudeTerminalId}
        />,
      );
      const term = MockTerminal.instances[0];
      if (!term) throw new Error("terminal not created");
      const switchTo = (next: string | null): void =>
        view.rerender(
          <TerminalView session={f.session} claudeTerminalId={next} />,
        );
      return { term, input, switchTo };
    }

    function openExitConfirm(term: {
      emitKey(e: Partial<KeyboardEvent>): boolean;
    }) {
      term.emitKey({ key: "c", keyCode: 67, ctrlKey: true });
      act(() => {
        term.emitKey({ key: "c", keyCode: 67, ctrlKey: true });
      });
    }

    function dialogButton(selector: string): Element {
      const button = document.querySelector(selector);
      if (!button) throw new Error(`${selector} not rendered`);
      return button;
    }

    it("holds the second press and asks first", () => {
      const { term } = renderClaudeTerminal();
      expect(term.emitKey({ key: "c", keyCode: 67, ctrlKey: true })).toBe(true);
      let handled = true;
      act(() => {
        handled = term.emitKey({ key: "c", keyCode: 67, ctrlKey: true });
      });
      expect(handled).toBe(false);
      expect(screen.getByRole("dialog")).toBeTruthy();
    });

    it("sends nothing on cancel and keeps the Claude Session", () => {
      const { term, input } = renderClaudeTerminal();
      term.emitKey({ key: "c", keyCode: 67, ctrlKey: true });
      act(() => {
        term.emitKey({ key: "c", keyCode: 67, ctrlKey: true });
      });
      fireEvent.click(dialogButton(".confirm-dialog-cancel"));
      act(() => {
        vi.runAllTimers();
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(input).not.toHaveBeenCalled();
    });

    it("sends the press twice on confirm so Claude Code exits", () => {
      const { term, input } = renderClaudeTerminal();
      term.emitKey({ key: "d", keyCode: 68, ctrlKey: true });
      act(() => {
        term.emitKey({ key: "d", keyCode: 68, ctrlKey: true });
      });
      fireEvent.click(dialogButton(".confirm-dialog-confirm"));
      act(() => {
        vi.runAllTimers();
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(input.mock.calls).toEqual([["\x04"], ["\x04"]]);
    });

    it("lets a second press through once the window has passed", () => {
      const { term } = renderClaudeTerminal();
      term.emitKey({ key: "c", keyCode: 67, ctrlKey: true });
      vi.advanceTimersByTime(2000);
      expect(term.emitKey({ key: "c", keyCode: 67, ctrlKey: true })).toBe(true);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("drops the confirmation when another Cockpit Terminal is selected", () => {
      const { term, input, switchTo } = renderClaudeTerminal();
      openExitConfirm(term);
      switchTo("B");
      expect(screen.queryByRole("dialog")).toBeNull();
      switchTo("A");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(input).not.toHaveBeenCalled();
    });

    it("drops the confirmation once the Claude Session has ended", () => {
      const { term, switchTo } = renderClaudeTerminal();
      openExitConfirm(term);
      switchTo(null);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("does not replay into a terminal selected right after confirming", () => {
      const { term, input, switchTo } = renderClaudeTerminal();
      openExitConfirm(term);
      fireEvent.click(dialogButton(".confirm-dialog-confirm"));
      switchTo("B");
      act(() => {
        vi.runAllTimers();
      });
      expect(input.mock.calls).toEqual([["\x03"]]);
    });

    it("does not pair a press with one made in another Cockpit Terminal", () => {
      const { term, switchTo } = renderClaudeTerminal();
      term.emitKey({ key: "c", keyCode: 67, ctrlKey: true });
      switchTo("B");
      expect(term.emitKey({ key: "c", keyCode: 67, ctrlKey: true })).toBe(true);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("never asks in a terminal without a Claude Session", () => {
      const { term } = renderClaudeTerminal(null);
      term.emitKey({ key: "c", keyCode: 67, ctrlKey: true });
      expect(term.emitKey({ key: "c", keyCode: 67, ctrlKey: true })).toBe(true);
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("Cmd+C does not open the modal when the setting is disabled", () => {
    const f = fakeSession();
    render(<TerminalView session={f.session} clipboardEditEnabled={false} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");
    term.selection = "a\nb";
    let handled = false;
    act(() => {
      handled = term.emitKey({ key: "c", metaKey: true });
    });
    expect(handled).toBe(true);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("plain Right/Left are not intercepted (cursor movement stays xterm->pty)", () => {
    const f = fakeSession();
    const input = vi.spyOn(f.session, "input");
    render(<TerminalView session={f.session} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");
    expect(term.emitKey({ key: "ArrowRight" })).toBe(true);
    expect(term.emitKey({ key: "ArrowLeft" })).toBe(true);
    expect(input).not.toHaveBeenCalled();
  });

  it("Cmd+Shift+Right is not intercepted (does not interfere with selection extension, etc.)", () => {
    const f = fakeSession();
    const input = vi.spyOn(f.session, "input");
    render(<TerminalView session={f.session} />);
    const handled = MockTerminal.instances[0]?.emitKey({
      key: "ArrowRight",
      metaKey: true,
      shiftKey: true,
    });
    expect(handled).toBe(true);
    expect(input).not.toHaveBeenCalled();
  });

  it("plain Enter is not intercepted (submits as before)", () => {
    const f = fakeSession();
    const input = vi.spyOn(f.session, "input");
    render(<TerminalView session={f.session} />);
    const handled = MockTerminal.instances[0]?.emitKey({ key: "Enter" });
    expect(handled).toBe(true);
    expect(input).not.toHaveBeenCalled();
  });

  it("Option+Enter is not intercepted (xterm sends meta-return)", () => {
    const f = fakeSession();
    const input = vi.spyOn(f.session, "input");
    render(<TerminalView session={f.session} />);
    const handled = MockTerminal.instances[0]?.emitKey({
      key: "Enter",
      altKey: true,
    });
    expect(handled).toBe(true);
    expect(input).not.toHaveBeenCalled();
  });

  it("Shift+Enter during IME composition (isComposing) is not intercepted (does not break composition)", () => {
    const f = fakeSession();
    const input = vi.spyOn(f.session, "input");
    render(<TerminalView session={f.session} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");

    // Intercepting during composition and returning false skips xterm's compositionHelper.keydown
    // so the committed text is lost. It should pass through (true).
    const handled = term.emitKey({
      key: "Enter",
      shiftKey: true,
      isComposing: true,
    });
    expect(handled).toBe(true);
    expect(input).not.toHaveBeenCalled();
  });

  it("Cmd+Right during IME composition (keyCode 229) is not intercepted", () => {
    const f = fakeSession();
    const input = vi.spyOn(f.session, "input");
    render(<TerminalView session={f.session} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");

    // isComposing can be false around compositionend, so we also check keyCode 229.
    const handled = term.emitKey({
      key: "ArrowRight",
      metaKey: true,
      keyCode: 229,
    });
    expect(handled).toBe(true);
    expect(input).not.toHaveBeenCalled();
  });

  it("copies automatically on selection", () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const f = fakeSession();
    render(<TerminalView session={f.session} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");

    term.selection = "copied text";
    term.emitSelectionChange();
    vi.advanceTimersByTime(300);
    expect(writeText).toHaveBeenCalledWith("copied text");
  });

  it("does not copy a selection of only spaces (a right-click on blank space)", () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const f = fakeSession();
    render(<TerminalView session={f.session} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");
    term.selection = "   ";
    term.emitSelectionChange();
    vi.advanceTimersByTime(300);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("does not copy an empty selection", () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const f = fakeSession();
    render(<TerminalView session={f.session} />);
    MockTerminal.instances[0]?.emitSelectionChange();
    vi.advanceTimersByTime(300);
    expect(writeText).not.toHaveBeenCalled();
  });

  describe("right-click menu", () => {
    function rightClickWith(selection: string) {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { clipboard: { writeText } });
      const f = fakeSession();
      const { container } = render(<TerminalView session={f.session} />);
      const term = MockTerminal.instances[0];
      if (!term) throw new Error("terminal not created");
      term.selection = selection;
      const stack = container.querySelector(".terminal-stack");
      if (!stack) throw new Error("terminal stack not rendered");
      const ev = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY: 20,
      });
      act(() => void stack.dispatchEvent(ev));
      return { writeText, term, ev };
    }

    beforeEach(() => {
      share.shareText.mockClear();
      share.canShareText.mockReturnValue(true);
    });

    it("opens Copy and Share for a selection", () => {
      const { ev } = rightClickWith("selected text");
      expect(ev.defaultPrevented).toBe(true);
      const items = screen.getAllByRole("menuitem").map((b) => b.textContent);
      expect(items).toEqual(["コピー", "共有"]);
    });

    it("Copy writes the selection to the clipboard and closes the menu", () => {
      const { writeText } = rightClickWith("selected text");
      fireEvent.click(screen.getByRole("menuitem", { name: "コピー" }));
      expect(writeText).toHaveBeenCalledWith("selected text");
      expect(screen.queryByRole("menu")).toBeNull();
    });

    it("Share opens the share sheet for the selection and closes the menu", () => {
      rightClickWith("selected text");
      fireEvent.click(screen.getByRole("menuitem", { name: "共有" }));
      expect(share.shareText).toHaveBeenCalledWith(
        "selected text",
        expect.anything(),
      );
      expect(screen.queryByRole("menu")).toBeNull();
    });

    it("shows no Share where the share sheet is unavailable", () => {
      share.canShareText.mockReturnValue(false);
      rightClickWith("selected text");
      expect(screen.getAllByRole("menuitem")).toHaveLength(1);
    });

    it("opens no menu without a selection", () => {
      const { ev } = rightClickWith("");
      expect(ev.defaultPrevented).toBe(true);
      expect(screen.queryByRole("menu")).toBeNull();
    });

    it("opens no menu when right-clicking blank space selects only spaces", () => {
      rightClickWith("   ");
      expect(screen.queryByRole("menu")).toBeNull();
    });

    it("takes the keyboard while open, so Escape closes it instead of reaching the terminal", () => {
      const { term } = rightClickWith("selected text");
      const firstItem = screen.getByRole("menuitem", { name: "コピー" });
      expect(document.activeElement).toBe(firstItem);
      const terminalSaw = vi.fn();
      const input = document.createElement("textarea");
      input.addEventListener("keydown", terminalSaw);
      document.body.append(input);
      fireEvent.keyDown(input, { key: "Escape" });
      expect(terminalSaw).not.toHaveBeenCalled();
      expect(screen.queryByRole("menu")).toBeNull();
      expect(term.focusCount).toBeGreaterThan(0);
      input.remove();
    });

    it("closes on Escape and on a click outside, focusing the terminal again", () => {
      const { term } = rightClickWith("selected text");
      const focused = term.focusCount;
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByRole("menu")).toBeNull();
      expect(term.focusCount).toBe(focused + 1);

      const stack = document.querySelector(".terminal-stack");
      if (!stack) throw new Error("terminal stack not rendered");
      fireEvent.contextMenu(stack);
      const backdrop = document.querySelector(".session-context-backdrop");
      if (!backdrop) throw new Error("menu not open");
      fireEvent.click(backdrop);
      expect(screen.queryByRole("menu")).toBeNull();
    });
  });

  it("disposes xterm on unmount (does not dispose the session)", () => {
    const f = fakeSession();
    const { unmount } = render(<TerminalView session={f.session} />);
    unmount();
    expect(MockTerminal.instances[0]?.disposed).toBe(true);
  });

  it("calls term.focus exactly once on first mount (the initial focusNonce does not trigger an extra focus)", () => {
    const f = fakeSession();
    render(<TerminalView session={f.session} focusNonce={0} />);
    expect(MockTerminal.instances[0]?.focusCount).toBe(1);
  });

  it("calls term.focus again when focusNonce increases (on new session creation)", () => {
    const f = fakeSession();
    const { rerender } = render(
      <TerminalView session={f.session} focusNonce={0} />,
    );
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");
    expect(term.focusCount).toBe(1);
    rerender(<TerminalView session={f.session} focusNonce={1} />);
    expect(term.focusCount).toBe(2);
    rerender(<TerminalView session={f.session} focusNonce={2} />);
    expect(term.focusCount).toBe(3);
  });

  it("does not trigger an extra focus on a re-render where focusNonce is unchanged", () => {
    const f = fakeSession();
    const { rerender } = render(
      <TerminalView session={f.session} focusNonce={1} />,
    );
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");
    expect(term.focusCount).toBe(1);
    rerender(<TerminalView session={f.session} focusNonce={1} />);
    expect(term.focusCount).toBe(1);
  });

  it("does not crash when focusNonce is unspecified and focuses only on first mount (backward compatible)", () => {
    const f = fakeSession();
    render(<TerminalView session={f.session} />);
    expect(MockTerminal.instances[0]?.focusCount).toBe(1);
  });

  describe("kept live in the background", () => {
    const RESTORE = "\x1b[?1049l\x1b[H\x1b[2J\x1b[3J";

    it("holds its full history, hidden or shown", () => {
      const { session } = fakeSession();
      const props = { session, startSize: { cols: 80, rows: 24 } };
      const view = render(<TerminalView {...props} active={false} />);
      const options = MockTerminal.instances[0]?.options;
      expect(options?.scrollback).toBe(TERMINAL_SCROLLBACK_LINES);
      view.rerender(<TerminalView {...props} active />);
      view.rerender(<TerminalView {...props} active={false} />);
      expect(options?.scrollback).toBe(TERMINAL_SCROLLBACK_LINES);
    });

    it("starts at the size it is given while hidden and unable to measure itself", () => {
      const f = fakeSession();
      const start = vi.spyOn(f.session, "start");
      fitTarget = null;
      const view = render(
        <TerminalView session={f.session} active={false} startSize={null} />,
      );
      expect(start).not.toHaveBeenCalled();
      view.rerender(
        <TerminalView
          session={f.session}
          active={false}
          startSize={{ cols: 120, rows: 30 }}
        />,
      );
      expect(start).toHaveBeenCalledWith(120, 30);
    });

    it("follows the size of the terminal shown while hidden, so it is not drawn at a stale width once shown", () => {
      const f = fakeSession();
      const resize = vi.spyOn(f.session, "resize");
      fitTarget = null;
      const view = render(
        <TerminalView
          session={f.session}
          active={false}
          startSize={{ cols: 120, rows: 30 }}
        />,
      );
      view.rerender(
        <TerminalView
          session={f.session}
          active={false}
          startSize={{ cols: 100, rows: 28 }}
        />,
      );
      expect(resize).toHaveBeenLastCalledWith(100, 28);
      expect(MockTerminal.instances[0]?.cols).toBe(100);
    });

    it("reports when its history is written, and the cells its buffer holds", async () => {
      const f = fakeSession();
      const onLive = vi.fn();
      const onCells = vi.fn();
      render(
        <TerminalView
          session={f.session}
          cockpitTerminalId="a"
          active={false}
          onLive={onLive}
          onCells={onCells}
        />,
      );
      const term = MockTerminal.instances[0];
      if (!term) throw new Error("terminal not created");
      term.buffer.active.length = 300;
      await act(async () => {
        f.emitData(`${RESTORE}a$ ls\x1b]7790;end;a\x07`);
      });
      expect(onLive).toHaveBeenCalledTimes(1);
      expect(onCells).toHaveBeenLastCalledWith(300 * term.cols);
    });

    it("takes focus and fits once shown", () => {
      const f = fakeSession();
      const resize = vi.spyOn(f.session, "resize");
      fitTarget = null;
      const view = render(
        <TerminalView
          session={f.session}
          active={false}
          startSize={{ cols: 120, rows: 30 }}
        />,
      );
      const term = MockTerminal.instances[0];
      if (!term) throw new Error("terminal not created");
      const focused = term.focusCount;
      fitTarget = { cols: 100, rows: 28 };
      view.rerender(
        <TerminalView
          session={f.session}
          active={true}
          startSize={{ cols: 120, rows: 30 }}
        />,
      );
      expect(term.focusCount).toBeGreaterThan(focused);
      expect(resize).toHaveBeenLastCalledWith(100, 28);
    });

    it("reports the size it measured to, once per change", () => {
      const f = fakeSession();
      const onSize = vi.fn();
      fitTarget = { cols: 143, rows: 40 };
      render(<TerminalView session={f.session} onSize={onSize} />);
      const term = MockTerminal.instances[0];
      if (!term) throw new Error("terminal not created");
      term.emitRender();
      expect(onSize).toHaveBeenCalledTimes(1);
      expect(onSize).toHaveBeenCalledWith({ cols: 143, rows: 40 });
    });
  });

  it("does not start while cells are unsettled (unmeasurable), avoiding term.open at 80x24", () => {
    const f = fakeSession();
    const start = vi.spyOn(f.session, "start");
    fitTarget = null; // cells unsettled right after term.open -> actual size unavailable
    render(<TerminalView session={f.session} />);
    expect(start).not.toHaveBeenCalled();
  });

  it("does not start while proposeDimensions returns an undersized actual size (tiny frame), so the shared window is not collapsed", () => {
    const f = fakeSession();
    const start = vi.spyOn(f.session, "start");
    // A situation where a mid-layout frame returns a "small but positive integer" actual size rather than undefined.
    fitTarget = { cols: 5, rows: 3 };
    render(<TerminalView session={f.session} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");
    expect(start).not.toHaveBeenCalled();

    // Once layout settles and an actual size is available, start at that size (don't start at a tiny size).
    fitTarget = { cols: 143, rows: 40 };
    term.emitRender();
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(143, 40);
  });

  it("does not send resize for an undersized actual-size frame after start, so the shared window is not collapsed", () => {
    const f = fakeSession();
    const resize = vi.spyOn(f.session, "resize");
    fitTarget = { cols: 143, rows: 40 }; // measurable at mount, so start(143,40)
    render(<TerminalView session={f.session} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");

    // Even if the ResizeObserver/onRender grabs a transient tiny value, don't fire a resize.
    fitTarget = { cols: 4, rows: 2 };
    term.emitRender();
    expect(resize).not.toHaveBeenCalled();
  });

  it("starts at the actual size after cells settle on the first onRender (does not open at 80x24)", () => {
    const f = fakeSession();
    const start = vi.spyOn(f.session, "start");
    const resize = vi.spyOn(f.session, "resize");
    fitTarget = null;
    render(<TerminalView session={f.session} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");
    expect(start).not.toHaveBeenCalled();

    fitTarget = { cols: 143, rows: 40 };
    term.emitRender();
    // Since start carries the actual size, no wasteful 80x24->143x40 resize resend occurs.
    expect(start).toHaveBeenCalledWith(143, 40);
    expect(resize).not.toHaveBeenCalled();
  });

  it("sends resize when the size changes after start (fixes the black gap to the right of the main area)", () => {
    const f = fakeSession();
    const resize = vi.spyOn(f.session, "resize");
    fitTarget = { cols: 100, rows: 30 }; // measurable at mount, so start(100,30)
    render(<TerminalView session={f.session} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");

    fitTarget = { cols: 143, rows: 40 };
    term.emitRender();
    expect(resize).toHaveBeenCalledWith(143, 40);
  });

  it("does not send resize when the size is unchanged after start (suppresses no-op sends)", () => {
    const f = fakeSession();
    const resize = vi.spyOn(f.session, "resize");
    fitTarget = { cols: 80, rows: 24 };
    render(<TerminalView session={f.session} />);
    MockTerminal.instances[0]?.emitRender(); // no change
    expect(resize).not.toHaveBeenCalled();
  });

  it("force-resends resize at the current view's actual size when resizeNonce increases (reclaims the shared window even when the size is unchanged)", () => {
    const f = fakeSession();
    const resize = vi.spyOn(f.session, "resize");
    fitTarget = { cols: 143, rows: 40 }; // start(143,40) at mount
    const { rerender } = render(
      <TerminalView session={f.session} resizeNonce={0} />,
    );
    // Unlike the no-op suppression in applySize, on window/tab switches we resend even for the same value.
    rerender(<TerminalView session={f.session} resizeNonce={1} />);
    expect(resize).toHaveBeenCalledWith(143, 40);
  });

  it("does not resend resize for the initial or unchanged resizeNonce", () => {
    const f = fakeSession();
    const resize = vi.spyOn(f.session, "resize");
    fitTarget = { cols: 143, rows: 40 };
    const { rerender } = render(
      <TerminalView session={f.session} resizeNonce={0} />,
    );
    rerender(<TerminalView session={f.session} resizeNonce={0} />);
    expect(resize).not.toHaveBeenCalled();
  });

  it("does not resize on a resizeNonce increase before start (unmeasured, so the shared window is not collapsed)", () => {
    const f = fakeSession();
    const resize = vi.spyOn(f.session, "resize");
    fitTarget = null; // cells unsettled, not started
    const { rerender } = render(
      <TerminalView session={f.session} resizeNonce={0} />,
    );
    rerender(<TerminalView session={f.session} resizeNonce={1} />);
    expect(resize).not.toHaveBeenCalled();
  });

  it("starts only once (does not double-start even across multiple onRenders)", () => {
    const f = fakeSession();
    const start = vi.spyOn(f.session, "start");
    fitTarget = null;
    render(<TerminalView session={f.session} />);
    const term = MockTerminal.instances[0];
    if (!term) throw new Error("terminal not created");

    fitTarget = { cols: 100, rows: 30 };
    term.emitRender();
    expect(start).toHaveBeenCalledTimes(1);
    expect(term.renderDisposed).toBe(true);

    // After start, the onRender subscription is disposed. Subsequent onRenders don't re-start.
    fitTarget = { cols: 200, rows: 60 };
    term.emitRender();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("after a StrictMode double mount, a focusNonce increase focuses only the live term (does not touch the disposed one)", () => {
    const f = fakeSession();
    const { rerender } = render(
      <StrictMode>
        <TerminalView session={f.session} focusNonce={0} />
      </StrictMode>,
    );
    // StrictMode: mount->cleanup (first is disposed)->mount (the second survives).
    const disposed = MockTerminal.instances[0];
    const live = MockTerminal.instances.at(-1);
    if (!disposed || !live) throw new Error("terminals not created");
    expect(disposed.disposed).toBe(true);
    expect(live.disposed).toBe(false);
    const disposedFocusBefore = disposed.focusCount;

    rerender(
      <StrictMode>
        <TerminalView session={f.session} focusNonce={1} />
      </StrictMode>,
    );
    expect(live.focusCount).toBeGreaterThan(0);
    // Focus on a disposed instance does not increase (termRef was nulled in cleanup).
    expect(disposed.focusCount).toBe(disposedFocusBefore);
  });

  describe("in-session find bar (issue #35)", () => {
    const PLACEHOLDER = "セッション内を検索";

    function renderStarted() {
      fitTarget = { cols: 80, rows: 24 };
      const f = fakeSession();
      render(<TerminalView session={f.session} />);
      const term = MockTerminal.instances[0];
      if (!term) throw new Error("terminal not created");
      return { term, session: f.session };
    }

    it("opens on Cmd+F and swallows the key (does not forward to the pty)", () => {
      const { term } = renderStarted();
      let forwarded = true;
      act(() => {
        forwarded = term.emitKey({ key: "f", metaKey: true });
      });
      expect(forwarded).toBe(false);
      expect(screen.getByPlaceholderText(PLACEHOLDER)).toBeTruthy();
    });

    it("prefills the query from the selection's first line only (newlines never match)", () => {
      const { term } = renderStarted();
      term.selection = "foo\nbar";
      act(() => term.emitKey({ key: "f", metaKey: true }));
      expect(
        (screen.getByPlaceholderText(PLACEHOLDER) as HTMLInputElement).value,
      ).toBe("foo");
    });

    it("closes again on Cmd+F from the terminal", () => {
      const { term } = renderStarted();
      act(() => term.emitKey({ key: "f", metaKey: true }));
      act(() => term.emitKey({ key: "f", metaKey: true }));
      expect(screen.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
    });

    it("keeps the same terminal across a toggle (scrollback is not rebuilt)", () => {
      const { term } = renderStarted();
      act(() => term.emitKey({ key: "f", metaKey: true }));
      act(() => term.emitKey({ key: "f", metaKey: true }));
      expect(MockTerminal.instances).toHaveLength(1);
    });

    it("closes on Cmd+F pressed in the find field", () => {
      const { term } = renderStarted();
      act(() => term.emitKey({ key: "f", metaKey: true }));
      const focusedBefore = term.focusCount;
      fireEvent.keyDown(screen.getByPlaceholderText(PLACEHOLDER), {
        key: "f",
        metaKey: true,
      });
      expect(screen.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
      expect(term.focusCount).toBeGreaterThan(focusedBefore);
    });

    it("leaves the bar open on Cmd+Shift+F in the find field", () => {
      const { term } = renderStarted();
      act(() => term.emitKey({ key: "f", metaKey: true }));
      fireEvent.keyDown(screen.getByPlaceholderText(PLACEHOLDER), {
        key: "F",
        metaKey: true,
        shiftKey: true,
      });
      expect(screen.queryByPlaceholderText(PLACEHOLDER)).not.toBeNull();
    });

    it("focuses the find field when the bar opens", () => {
      const { term } = renderStarted();
      act(() => term.emitKey({ key: "f", metaKey: true }));
      expect(document.activeElement).toBe(
        screen.getByPlaceholderText(PLACEHOLDER),
      );
    });

    it("closes on Cmd+F once a match button holds focus", () => {
      const { term } = renderStarted();
      act(() => term.emitKey({ key: "f", metaKey: true }));
      const [previous] = screen.getAllByRole("button");
      if (!previous) throw new Error("find bar buttons not rendered");
      fireEvent.keyDown(previous, { key: "f", metaKey: true });
      expect(screen.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
    });

    it("does not close on the IME-cancelling Escape (isComposing)", () => {
      const { term } = renderStarted();
      act(() => term.emitKey({ key: "f", metaKey: true }));
      fireEvent.keyDown(screen.getByPlaceholderText(PLACEHOLDER), {
        key: "Escape",
        isComposing: true,
      });
      expect(screen.queryByPlaceholderText(PLACEHOLDER)).not.toBeNull();
    });

    it("does not navigate on the IME composition-confirming Enter (isComposing)", () => {
      const { term } = renderStarted();
      act(() => term.emitKey({ key: "f", metaKey: true }));
      const search = MockSearchAddon.instances[0];
      if (!search) throw new Error("search addon not loaded");
      const input = screen.getByPlaceholderText(PLACEHOLDER);
      fireEvent.change(input, { target: { value: "foo" } });
      const before = search.findNextCalls.length;
      fireEvent.keyDown(input, { key: "Enter", isComposing: true });
      expect(search.findNextCalls).toHaveLength(before);
    });

    it("does not open on Ctrl+F (left to the shell's forward-char)", () => {
      const { term } = renderStarted();
      let forwarded = false;
      act(() => {
        forwarded = term.emitKey({ key: "f", ctrlKey: true });
      });
      expect(forwarded).toBe(true);
      expect(screen.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
    });

    it("runs an incremental search while typing", () => {
      const { term } = renderStarted();
      act(() => term.emitKey({ key: "f", metaKey: true }));
      fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), {
        target: { value: "foo" },
      });
      const search = MockSearchAddon.instances[0];
      if (!search) throw new Error("search addon not loaded");
      expect(search.findNextCalls.at(-1)?.term).toBe("foo");
      expect(search.findNextCalls.at(-1)?.options).toMatchObject({
        incremental: true,
      });
    });

    it("navigates with Enter (non-incremental) and centers the match", () => {
      const { term } = renderStarted();
      const search = MockSearchAddon.instances[0];
      if (!search) throw new Error("search addon not loaded");
      search.nextResult = true;
      term.selectionPosition = {
        start: { x: 1, y: 100 },
        end: { x: 5, y: 100 },
      };
      act(() => term.emitKey({ key: "f", metaKey: true }));
      const input = screen.getByPlaceholderText(PLACEHOLDER);
      fireEvent.change(input, { target: { value: "foo" } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(search.findNextCalls.at(-1)?.options).toMatchObject({
        incremental: false,
      });
      // rows 24, match on 1-based line 100 => scroll top to 100 - 1 - 12 = 87
      expect(term.scrollToLineArg).toBe(87);
    });

    it("navigates backwards with Shift+Enter", () => {
      const { term } = renderStarted();
      const search = MockSearchAddon.instances[0];
      if (!search) throw new Error("search addon not loaded");
      act(() => term.emitKey({ key: "f", metaKey: true }));
      const input = screen.getByPlaceholderText(PLACEHOLDER);
      fireEvent.change(input, { target: { value: "foo" } });
      fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
      expect(search.findPreviousCalls.at(-1)?.term).toBe("foo");
    });

    it("closes on Escape, clearing decorations and refocusing the terminal", () => {
      const { term } = renderStarted();
      const search = MockSearchAddon.instances[0];
      if (!search) throw new Error("search addon not loaded");
      act(() => term.emitKey({ key: "f", metaKey: true }));
      const focusBefore = term.focusCount;
      fireEvent.keyDown(screen.getByPlaceholderText(PLACEHOLDER), {
        key: "Escape",
      });
      expect(screen.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
      expect(search.clearCount).toBeGreaterThan(0);
      expect(term.focusCount).toBeGreaterThan(focusBefore);
    });
  });

  describe("previewing a paste from its placeholder", () => {
    function renderWithClipboard(
      image: Blob | null = null,
      claudeTerminalId: string | null = "t1",
    ) {
      const f = fakeSession();
      fitTarget = { cols: 80, rows: 24 };
      const readImage = vi.fn(async () => image);
      vi.stubGlobal("URL", {
        ...URL,
        createObjectURL: vi.fn(() => "blob:pasted"),
        revokeObjectURL: vi.fn(),
      });
      render(
        <TerminalView
          session={f.session}
          cockpitTerminalId="t1"
          claudeTerminalId={claudeTerminalId}
          clipboardApi={{ readImage }}
        />,
      );
      const term = MockTerminal.instances[0];
      if (!term) throw new Error("terminal not created");
      term.setLines(["> "]);
      return { f, term, readImage };
    }

    function hover(link: ILink | undefined): void {
      if (!link) throw new Error("no link");
      act(() => link.hover?.(new MouseEvent("mousemove"), link.text));
    }

    it("shows the image a Ctrl+V pasted when its [Image #N] is hovered", async () => {
      const { f, term, readImage } = renderWithClipboard(
        new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
      );
      term.emitKey({ key: "v", ctrlKey: true });
      await act(async () => undefined);
      expect(readImage).toHaveBeenCalledTimes(1);
      term.setLines(["> look [Image #4]"]);
      f.emitData("redraw");

      const links = term.linksAt(1);
      expect(links.map((l) => l.range)).toEqual([
        { start: { x: 8, y: 1 }, end: { x: 17, y: 1 } },
      ]);
      hover(links[0]);
      const tip = screen.getByRole("tooltip");
      expect(tip.querySelector("img")?.getAttribute("src")).toBe("blob:pasted");
      expect(tip.textContent).toContain("Image #4");
    });

    it("shows the image a Cmd+V pasted (a paste with no text) when its [Image #N] is hovered", async () => {
      const { f, term, readImage } = renderWithClipboard(
        new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
      );
      const paste = new Event("paste", { bubbles: true });
      Object.defineProperty(paste, "clipboardData", {
        value: { getData: () => "" },
      });
      term.element?.dispatchEvent(paste);
      await act(async () => undefined);
      expect(readImage).toHaveBeenCalledTimes(1);
      term.setLines(["> look [Image #2]"]);
      f.emitData("redraw");

      hover(term.linksAt(1)[0]);
      const tip = screen.getByRole("tooltip");
      expect(tip.querySelector("img")?.getAttribute("src")).toBe("blob:pasted");
      expect(tip.textContent).toContain("Image #2");
    });

    it("shows the text a paste carried when its [Pasted text #N +M lines] is hovered", () => {
      const { f, term, readImage } = renderWithClipboard();
      const paste = new Event("paste", { bubbles: true });
      Object.defineProperty(paste, "clipboardData", {
        value: { getData: () => "first\nsecond\nthird" },
      });
      term.element?.dispatchEvent(paste);
      term.setLines(["> spec [Pasted text #2 +2 lines]"]);
      f.emitData("redraw");

      hover(term.linksAt(1)[0]);
      const tip = screen.getByRole("tooltip");
      expect(tip.textContent).toContain("Pasted text #2");
      expect(
        [...tip.querySelectorAll(".paste-preview-line")].map(
          (l) => l.textContent,
        ),
      ).toEqual(["first", "second", "third"]);
      expect(readImage).not.toHaveBeenCalled();
    });

    it("does not read the clipboard on a paste with no text when Claude Code is not running", async () => {
      const { term, readImage } = renderWithClipboard(
        new Blob([new Uint8Array([1])], { type: "image/png" }),
        null,
      );
      const paste = new Event("paste", { bubbles: true });
      Object.defineProperty(paste, "clipboardData", {
        value: { getData: () => "" },
      });
      term.element?.dispatchEvent(paste);
      await act(async () => undefined);
      expect(readImage).not.toHaveBeenCalled();
    });

    it("does not read the clipboard on Ctrl+V when Claude Code is not running", async () => {
      const { term, readImage } = renderWithClipboard(
        new Blob([new Uint8Array([1])], { type: "image/png" }),
        null,
      );
      term.emitKey({ key: "v", ctrlKey: true });
      await act(async () => undefined);
      expect(readImage).not.toHaveBeenCalled();
    });

    it("offers no preview while the screen still belongs to the terminal switched away from", async () => {
      const f = fakeSession();
      fitTarget = { cols: 80, rows: 24 };
      vi.stubGlobal("URL", {
        ...URL,
        createObjectURL: vi.fn(() => "blob:pasted"),
        revokeObjectURL: vi.fn(),
      });
      const view = (id: string) => (
        <TerminalView
          session={f.session}
          cockpitTerminalId={id}
          claudeTerminalId={id}
          clipboardApi={{
            readImage: async () => new Blob([new Uint8Array([1])]),
          }}
        />
      );
      const { rerender } = render(view("t1"));
      const term = MockTerminal.instances[0];
      if (!term) throw new Error("terminal not created");
      term.setLines(["> "]);
      term.emitKey({ key: "v", ctrlKey: true });
      await act(async () => undefined);
      term.setLines(["> [Image #1]"]);
      f.emitData("redraw");
      expect(term.linksAt(1)).toHaveLength(1);

      rerender(view("t2"));
      rerender(view("t1"));
      expect(term.linksAt(1)).toEqual([]);
      f.emitData("\x1b[3Jreplay");
      expect(term.linksAt(1)).toHaveLength(1);
    });

    it("offers no preview for a placeholder whose paste it did not see", () => {
      const { f, term } = renderWithClipboard();
      term.setLines(["> [Image #1] [Pasted text #2 +3 lines]"]);
      f.emitData("redraw");
      expect(term.linksAt(1)).toEqual([]);
    });

    it("closes once the pointer leaves the placeholder", async () => {
      const { f, term } = renderWithClipboard(
        new Blob([new Uint8Array([1])], { type: "image/png" }),
      );
      term.emitKey({ key: "v", ctrlKey: true });
      await act(async () => undefined);
      term.setLines(["> [Image #1]"]);
      f.emitData("redraw");
      vi.useFakeTimers();
      const [link] = term.linksAt(1);
      hover(link);
      act(() => link?.leave?.(new MouseEvent("mouseleave"), link.text));
      expect(screen.getByRole("tooltip")).toBeTruthy();
      act(() => vi.advanceTimersByTime(200));
      expect(screen.queryByRole("tooltip")).toBeNull();
    });
  });

  describe("past screen", () => {
    function scrolledTo(viewportY: number, baseY: number) {
      const f = fakeSession();
      const view = render(<TerminalView session={f.session} />);
      const term = MockTerminal.instances.at(-1);
      if (!term) throw new Error("terminal not created");
      term.buffer.active.viewportY = viewportY;
      term.buffer.active.baseY = baseY;
      act(() => term.emitScroll());
      return { term, container: view.container };
    }

    it("marks the screen as past once the view is scrolled up from the latest output", () => {
      const { container } = scrolledTo(390, 400);
      expect(container.querySelector(".past-screen")).not.toBeNull();
    });

    it("fades the edges that have more history beyond them", () => {
      const fadedEdges = (container: HTMLElement) =>
        [...container.querySelectorAll<HTMLElement>(".terminal-edge-fade")].map(
          (e) => e.dataset.edge,
        );
      expect(fadedEdges(scrolledTo(120, 400).container)).toEqual([
        "top",
        "bottom",
      ]);
      cleanup();
      expect(fadedEdges(scrolledTo(0, 400).container)).toEqual(["bottom"]);
      cleanup();
      expect(fadedEdges(scrolledTo(400, 400).container)).toEqual(["top"]);
    });

    it("labels the tag with where it goes", () => {
      const { container } = scrolledTo(120, 400);
      const tag = container.querySelector(".past-screen-tag");
      expect(tag?.textContent).toBe("↓ 最新へ");
      expect(tag?.getAttribute("aria-label")).toBe("最新の出力へ移動");
    });

    it("shows nothing at the latest output", () => {
      const { container } = scrolledTo(400, 400);
      expect(container.querySelector(".past-screen")).toBeNull();
    });

    it("shows nothing for a full-screen program", () => {
      const f = fakeSession();
      const view = render(<TerminalView session={f.session} />);
      const term = MockTerminal.instances[0];
      if (!term) throw new Error("terminal not created");
      term.buffer.active.type = "alternate";
      term.buffer.active.baseY = 400;
      act(() => term.emitScroll());
      expect(view.container.querySelector(".past-screen")).toBeNull();
    });

    it("jumps to the latest output from the tag and clears the mark once there", () => {
      const { term, container } = scrolledTo(120, 400);
      const tag =
        container.querySelector<HTMLButtonElement>(".past-screen-tag");
      if (!tag) throw new Error("tag not shown");
      fireEvent.click(tag);
      expect(term.scrollToBottomSmoothness).toEqual([0]);

      term.buffer.active.viewportY = 400;
      act(() => term.emitScroll());
      expect(container.querySelector(".past-screen")).toBeNull();
    });

    it("does not pull the view back down on later output once scrolled up again after the jump", () => {
      const f = fakeSession();
      render(<TerminalView session={f.session} />);
      const term = MockTerminal.instances[0];
      if (!term) throw new Error("terminal not created");
      term.buffer.active.viewportY = 120;
      term.buffer.active.baseY = 400;
      act(() => term.emitScroll());
      const tag = document.querySelector<HTMLButtonElement>(".past-screen-tag");
      if (!tag) throw new Error("tag not shown");
      fireEvent.click(tag);
      const jumps = term.scrollToBottomSmoothness.length;

      act(() => term.emitScroll());
      act(() => f.emitData("later output\r\n"));
      expect(term.scrollToBottomSmoothness).toHaveLength(jumps);
    });

    it("clears the mark once typing brings the view back to the latest output", () => {
      const { term, container } = scrolledTo(120, 400);
      act(() => term.emitData("y"));
      term.buffer.active.viewportY = 400;
      act(() => term.emitScroll());
      expect(container.querySelector(".past-screen")).toBeNull();
    });

    it("scrolls the terminal when the wheel turns over the tag", () => {
      const { term, container } = scrolledTo(120, 400);
      const tag = container.querySelector(".past-screen-tag");
      if (!tag) throw new Error("tag not shown");
      fireEvent.wheel(tag, { deltaY: -3, deltaMode: 1 });
      expect(term.scrolledLines).toEqual([-3]);
    });
  });

  describe("the notice for a program drawing wider than the view", () => {
    const notice = (): Element | null =>
      document.querySelector(".program-width-notice");
    const fixButton = (): HTMLButtonElement => {
      const button = document.querySelector<HTMLButtonElement>(
        ".program-width-notice-fix",
      );
      if (!button) throw new Error("no fix button");
      return button;
    };

    function renderWider(props: { active?: boolean; claude?: boolean } = {}) {
      vi.useFakeTimers();
      programWidth.wider = true;
      const f = fakeSession();
      const report = vi.fn(() => true);
      f.session.reportWidthMismatch = report;
      const resize = vi.spyOn(f.session, "resize");
      const input = vi.spyOn(f.session, "input");
      fitTarget = { cols: 80, rows: 24 };
      const view = render(
        <TerminalView
          session={f.session}
          cockpitTerminalId="a"
          claudeTerminalId={props.claude ? "a" : null}
          active={props.active ?? true}
        />,
      );
      const settle = (): void => {
        f.emitData("output\r\n");
        act(() => vi.advanceTimersByTime(500));
      };
      const unfixed = (): void => {
        settle();
        act(() => vi.advanceTimersByTime(1000));
      };
      return { f, resize, input, report, view, settle, unfixed };
    }

    it("re-sends the view's size by itself, without a notice or a key", () => {
      const { settle, resize, input } = renderWider();
      settle();
      expect(resize).toHaveBeenCalledWith(80, 24);
      expect(notice()).toBeNull();
      expect(input).not.toHaveBeenCalled();
    });

    it("asks a running Claude Code for one redraw when the size did not help, then shows the notice", () => {
      const { settle, input } = renderWider({ claude: true });
      settle();
      act(() => vi.advanceTimersByTime(1000));
      expect(input).toHaveBeenCalledWith("\x0c");
      expect(notice()).toBeNull();
      act(() => vi.advanceTimersByTime(1000));
      settle();
      expect(notice()).not.toBeNull();
      expect(input).toHaveBeenCalledTimes(1);
    });

    it("sends no key to a terminal without Claude Code, and shows the notice", () => {
      const { settle, input } = renderWider();
      settle();
      act(() => vi.advanceTimersByTime(1000));
      expect(notice()).not.toBeNull();
      expect(input).not.toHaveBeenCalled();
    });

    it("leaves a screen that recovered alone", () => {
      const { settle, input, f } = renderWider({ claude: true });
      settle();
      programWidth.wider = false;
      f.emitData("redrawn\r\n");
      act(() => vi.advanceTimersByTime(1000));
      expect(notice()).toBeNull();
      expect(input).not.toHaveBeenCalled();
    });

    it("reports the mismatch ahead of the resize, and that it recovered", () => {
      const { settle, resize, report } = renderWider();
      resize.mockClear();
      settle();
      expect(report).toHaveBeenCalledWith({
        stage: "detected",
        tried: "none",
        viewCols: 80,
        viewRows: 24,
        fitCols: 80,
      });
      expect(report.mock.invocationCallOrder[0]).toBeLessThan(
        resize.mock.invocationCallOrder[0] ?? 0,
      );
      programWidth.wider = false;
      act(() => vi.advanceTimersByTime(1000));
      expect(report).toHaveBeenLastCalledWith(
        expect.objectContaining({ stage: "recovered", tried: "resize" }),
      );
    });

    it("waits to try anything while the server cannot be reached", () => {
      const { settle, resize, input, report } = renderWider({ claude: true });
      report.mockReturnValue(false);
      settle();
      act(() => vi.advanceTimersByTime(5000));
      expect(input).not.toHaveBeenCalled();
      expect(notice()).toBeNull();
      resize.mockClear();
      report.mockReturnValue(true);
      act(() => vi.advanceTimersByTime(500));
      expect(resize).toHaveBeenCalledWith(80, 24);
    });

    it("leaves a screen still showing the terminal switched away from alone", async () => {
      const { view, f, resize } = renderWider();
      programWidth.wider = false;
      f.emitData(`${RESTORE_START}history\x1b]7790;end;a\x07`);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      view.rerender(
        <TerminalView session={f.session} cockpitTerminalId="b" active />,
      );
      programWidth.wider = true;
      resize.mockClear();
      f.emitData("output of a\r\n");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(resize).not.toHaveBeenCalled();
    });

    it("still appears while output keeps arriving, as a working Claude Code's spinner does", () => {
      const { f } = renderWider();
      for (let i = 0; i < 20; i++) {
        f.emitData("spinner\r");
        act(() => vi.advanceTimersByTime(100));
      }
      expect(notice()).not.toBeNull();
    });

    it("stays away for a terminal kept in the background", () => {
      const { settle } = renderWider({ active: false });
      settle();
      expect(notice()).toBeNull();
    });

    it("Fix re-sends the view's size, then asks the program to redraw", () => {
      const { unfixed, resize, input } = renderWider();
      unfixed();
      resize.mockClear();
      act(() => fixButton().click());
      expect(resize).toHaveBeenCalledWith(80, 24);
      expect(notice()).toBeNull();
      expect(input).not.toHaveBeenCalledWith("\x0c");
      act(() => vi.advanceTimersByTime(200));
      expect(input).toHaveBeenCalledWith("\x0c");
      expect(resize.mock.invocationCallOrder[0]).toBeLessThan(
        input.mock.invocationCallOrder.at(-1) ?? 0,
      );
    });

    it("does not come straight back from a check made before the redraw", () => {
      const { unfixed, f } = renderWider();
      unfixed();
      f.emitData("spinner\r");
      act(() => fixButton().click());
      act(() => vi.advanceTimersByTime(500));
      expect(notice()).toBeNull();
    });

    it("does not send the redraw to a terminal switched to in the meantime", () => {
      const { unfixed, input, view, f } = renderWider();
      unfixed();
      act(() => fixButton().click());
      view.rerender(
        <TerminalView session={f.session} cockpitTerminalId="b" active />,
      );
      act(() => vi.advanceTimersByTime(200));
      expect(input).not.toHaveBeenCalledWith("\x0c");
    });

    it("starts over for the terminal switched to", () => {
      const { unfixed, view, f } = renderWider();
      unfixed();
      view.rerender(
        <TerminalView session={f.session} cockpitTerminalId="b" active />,
      );
      expect(notice()).toBeNull();
    });

    it("stays closed after × while the mismatch lasts", () => {
      const { settle, unfixed } = renderWider();
      unfixed();
      const close = document.querySelector<HTMLButtonElement>(
        ".program-width-notice-close",
      );
      act(() => close?.click());
      settle();
      expect(notice()).toBeNull();
    });

    it("sends nothing once unmounted", () => {
      const { unfixed, input, view } = renderWider();
      unfixed();
      act(() => fixButton().click());
      view.unmount();
      act(() => vi.advanceTimersByTime(200));
      expect(input).not.toHaveBeenCalledWith("\x0c");
    });
  });
});
