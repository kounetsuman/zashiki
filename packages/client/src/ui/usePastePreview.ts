import type { IBufferRange, ILink, Terminal } from "@xterm/xterm";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ClipboardApi } from "../api/clipboard.js";
import { PasteBinder } from "../lib/paste-binder.js";
import {
  findPastePlaceholders,
  type PastedContent,
  type PastedImage,
  type PastePlaceholder,
  PasteStore,
} from "../lib/paste-placeholder.js";
import {
  type AnchorRect,
  type PreviewPlacement,
  previewPlacement,
  rowText,
} from "../lib/paste-preview-layout.js";
import { isImagePasteKey } from "./terminal-key-handler.js";

const CLOSE_DELAY_MS = 150;
/** How long after a switch the shared xterm may still show the terminal switched away from. */
const REPLAY_WAIT_MS = 2000;
const IMAGE_PREVIEW_SIZE = { width: 300, height: 260 };
const TEXT_PREVIEW_SIZE = { width: 560, height: 330 };

/** What useXtermTerminal calls into: the terminal it built, each keydown, and each finished write. */
export interface PastePreviewWiring {
  attach(term: Terminal): () => void;
  keydown(e: KeyboardEvent): void;
  /** `rebuilt`: the write cleared the scrollback to replay a terminal's history. */
  written(rebuilt: boolean): void;
}

export interface PastePreview {
  placeholder: PastePlaceholder;
  content: PastedContent;
  placement: PreviewPlacement;
}

function bottomScreen(term: Terminal): string[] {
  const buffer = term.buffer.active;
  const lines: string[] = [];
  for (let y = Math.max(0, buffer.length - term.rows); y < buffer.length; y++) {
    lines.push(buffer.getLine(y)?.translateToString(true) ?? "");
  }
  return lines;
}

function rowOf(term: Terminal, bufferLineNumber: number) {
  const line = term.buffer.active.getLine(bufferLineNumber - 1);
  if (!line) return null;
  const cells = [];
  for (let x = 0; x < line.length; x++) {
    const cell = line.getCell(x);
    cells.push({ chars: cell?.getChars() ?? "", width: cell?.getWidth() ?? 1 });
  }
  return rowText(cells);
}

function anchorOf(term: Terminal, range: IBufferRange): AnchorRect | null {
  const screen = term.element?.querySelector(".xterm-screen");
  if (!screen || term.cols === 0 || term.rows === 0) return null;
  const rect = screen.getBoundingClientRect();
  const cellWidth = rect.width / term.cols;
  const cellHeight = rect.height / term.rows;
  const row = range.start.y - 1 - term.buffer.active.viewportY;
  return {
    left: rect.left + (range.start.x - 1) * cellWidth,
    right: rect.left + range.end.x * cellWidth,
    top: rect.top + row * cellHeight,
    bottom: rect.top + (row + 1) * cellHeight,
  };
}

async function readPastedImage(
  clipboardApi: ClipboardApi,
): Promise<PastedImage | null> {
  const blob = await clipboardApi.readImage();
  if (blob === null) return null;
  return { kind: "image", url: URL.createObjectURL(blob), bytes: blob.size };
}

/**
 * Remembers what is pasted into the Claude Code prompt and shows it while the pointer rests on its
 * `[Image #N]` / `[Pasted text #N +M lines]` placeholder. Only pastes seen here get a preview.
 */
export function usePastePreview({
  cockpitTerminalId,
  claudeTerminalId,
  clipboardApi,
}: {
  cockpitTerminalId: string | null;
  /** The Cockpit Terminal running Claude Code, the only one whose image pastes read the clipboard. */
  claudeTerminalId: string | null;
  clipboardApi?: ClipboardApi;
}): {
  wiring: PastePreviewWiring;
  preview: PastePreview | null;
  keepOpen(): void;
  scheduleClose(): void;
} {
  const [preview, setPreview] = useState<PastePreview | null>(null);
  const cockpitTerminalIdRef = useRef(cockpitTerminalId);
  cockpitTerminalIdRef.current = cockpitTerminalId;
  const claudeTerminalIdRef = useRef(claudeTerminalId);
  claudeTerminalIdRef.current = claudeTerminalId;
  const clipboardApiRef = useRef(clipboardApi);
  clipboardApiRef.current = clipboardApi;
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const keepOpen = useCallback((): void => {
    if (closeTimerRef.current !== null) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  }, []);

  const scheduleClose = useCallback((): void => {
    keepOpen();
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setPreview(null);
    }, CLOSE_DELAY_MS);
  }, [keepOpen]);

  const close = useCallback((): void => {
    keepOpen();
    setPreview(null);
  }, [keepOpen]);

  const { wiring, switched, dispose } = useMemo(() => {
    let term: Terminal | null = null;
    let switchedAt: number | null = null;
    const showsSwitchedAwayScreen = (): boolean =>
      switchedAt !== null && Date.now() - switchedAt < REPLAY_WAIT_MS;
    const store = new PasteStore((url) => URL.revokeObjectURL(url));
    const binder = new PasteBinder({
      now: () => Date.now(),
      readScreen: () => (term ? bottomScreen(term) : []),
      store,
      revoke: (url) => URL.revokeObjectURL(url),
    });

    const show = (placeholder: PastePlaceholder, range: IBufferRange): void => {
      const id = cockpitTerminalIdRef.current;
      const content = id === null ? undefined : store.get(id, placeholder);
      const anchor = term ? anchorOf(term, range) : null;
      if (!content || !anchor || showsSwitchedAwayScreen()) return;
      keepOpen();
      setPreview({
        placeholder,
        content,
        placement: previewPlacement(
          anchor,
          { width: window.innerWidth, height: window.innerHeight },
          content.kind === "image" ? IMAGE_PREVIEW_SIZE : TEXT_PREVIEW_SIZE,
        ),
      });
    };

    const linksOn = (bufferLineNumber: number): ILink[] => {
      const id = cockpitTerminalIdRef.current;
      const row = term ? rowOf(term, bufferLineNumber) : null;
      if (id === null || row === null || showsSwitchedAwayScreen()) return [];
      return findPastePlaceholders(row.text)
        .filter((p) => store.get(id, p) !== undefined)
        .map((p) => {
          const range: IBufferRange = {
            start: { x: (row.columnOf[p.start] ?? 0) + 1, y: bufferLineNumber },
            end: { x: (row.columnOf[p.end - 1] ?? 0) + 1, y: bufferLineNumber },
          };
          return {
            range,
            text: p.text,
            decorations: { underline: true, pointerCursor: false },
            activate: () => undefined,
            hover: () => show(p, range),
            leave: scheduleClose,
          };
        });
    };

    const wiring: PastePreviewWiring = {
      attach(attached) {
        term = attached;
        const onPaste = (e: ClipboardEvent): void => {
          const id = cockpitTerminalIdRef.current;
          if (id === null || id !== claudeTerminalIdRef.current) return;
          if (e.clipboardData === null) return;
          const text = e.clipboardData.getData("text/plain");
          if (text) {
            binder.expectText(id, text);
            return;
          }
          // Cmd+V of a clipboard image reaches Claude Code as an empty paste; it then reads the image itself.
          const api = clipboardApiRef.current;
          if (api !== undefined) binder.expectImage(id, readPastedImage(api));
        };
        const element = attached.element;
        element?.addEventListener("paste", onPaste, true);
        const provider = attached.registerLinkProvider({
          provideLinks: (y, callback) => {
            const links = linksOn(y);
            callback(links.length > 0 ? links : undefined);
          },
        });
        const offScroll = attached.onScroll(close);
        return () => {
          element?.removeEventListener("paste", onPaste, true);
          provider.dispose();
          offScroll.dispose();
          binder.dispose();
          term = null;
        };
      },
      keydown(e) {
        const id = cockpitTerminalIdRef.current;
        const api = clipboardApiRef.current;
        if (
          id === null ||
          id !== claudeTerminalIdRef.current ||
          api === undefined ||
          !isImagePasteKey(e)
        ) {
          return;
        }
        binder.expectImage(id, readPastedImage(api));
      },
      written(rebuilt) {
        if (rebuilt) {
          switchedAt = null;
          binder.dispose();
        } else if (binder.waiting) {
          binder.screenChanged();
        }
      },
    };
    return {
      wiring,
      switched: () => {
        switchedAt = Date.now();
        binder.dispose();
      },
      dispose: () => {
        binder.dispose();
        store.clear();
      },
    };
  }, [keepOpen, scheduleClose, close]);

  useEffect(
    () => () => {
      keepOpen();
      dispose();
    },
    [dispose, keepOpen],
  );

  const lastShownRef = useRef(cockpitTerminalId);
  useEffect(() => {
    close();
    if (cockpitTerminalId === null) return;
    if (cockpitTerminalId !== lastShownRef.current) switched();
    lastShownRef.current = cockpitTerminalId;
  }, [cockpitTerminalId, close, switched]);

  return { wiring, preview, keepOpen, scheduleClose };
}
