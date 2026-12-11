import type { Terminal } from "@xterm/xterm";
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { CockpitTerminalsApi } from "../api/cockpit-terminals.js";
import { seamNeedles } from "../lib/conversation-seam.js";
import {
  type ConversationWindow,
  type FetchConversationPage,
  olderConversation,
  openConversation,
} from "../lib/conversation-window.js";

/** Rows past the banner's usual place are not worth reading for the seam. */
const SEAM_SCAN_ROWS = 2000;
/** After finding nothing older, how long another scroll past the top asks again. */
const RECHECK_AFTER_MS = 10_000;

function terminalRows(term: Terminal): string[] {
  const buffer = term.buffer.normal;
  const rows: string[] = [];
  for (let y = 0; y < buffer.length && rows.length < SEAM_SCAN_ROWS; y++) {
    const line = buffer.getLine(y);
    if (line === undefined) break;
    const text = line.translateToString(true);
    if (line.isWrapped && rows.length > 0) rows[rows.length - 1] += text;
    else rows.push(text);
  }
  return rows;
}

/**
 * The conversation of the Claude Session in a Cockpit Terminal that lies above what the terminal
 * holds. Nothing is asked of the server until `lookForOlder` is called; what it finds is shown once
 * `open` is.
 */
export function useConversationHistory(
  api: Pick<CockpitTerminalsApi, "history"> | undefined,
  cockpitTerminalId: string | null,
  termRef: RefObject<Terminal | null>,
): {
  conversation: ConversationWindow | null;
  shown: boolean;
  loadingOlder: boolean;
  lookForOlder(): void;
  /** Drops what `lookForOlder` found, unless it is shown. */
  forget(): void;
  open(): void;
  loadOlder(): void;
  close(): void;
} {
  const [conversation, setConversation] = useState<ConversationWindow | null>(
    null,
  );
  const [shown, setShown] = useState(false);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const [loadingOlder, setLoadingOlder] = useState(false);
  const conversationRef = useRef(conversation);
  conversationRef.current = conversation;
  const busyRef = useRef(false);
  const generationRef = useRef(0);
  const nothingOlderAtRef = useRef(new Map<string, number>());

  // biome-ignore lint/correctness/useExhaustiveDependencies: switching terminals is what drops the conversation shown.
  useEffect(() => {
    generationRef.current++;
    busyRef.current = false;
    setConversation(null);
    setShown(false);
    setLoadingOlder(false);
  }, [cockpitTerminalId]);

  const fetchPage = useCallback(
    (id: string): FetchConversationPage =>
      (page) => {
        if (api === undefined) throw new Error("no history api");
        return api.history(id, page);
      },
    [api],
  );

  const run = useCallback(
    (
      load: () => Promise<ConversationWindow | null>,
      onEmpty: () => void,
    ): void => {
      busyRef.current = true;
      const generation = generationRef.current;
      const current = (): boolean => generation === generationRef.current;
      void load()
        .then((loaded) => {
          if (!current()) return;
          if (loaded === null) onEmpty();
          else setConversation(loaded);
        })
        .catch(() => {
          if (current()) onEmpty();
        })
        .finally(() => {
          if (!current()) return;
          busyRef.current = false;
          setLoadingOlder(false);
        });
    },
    [],
  );

  const lookForOlder = useCallback((): void => {
    const term = termRef.current;
    const id = cockpitTerminalId;
    if (api === undefined || id === null || term === null) return;
    if (busyRef.current || conversationRef.current !== null) return;
    const checkedAt = nothingOlderAtRef.current.get(id);
    if (checkedAt !== undefined && Date.now() - checkedAt < RECHECK_AFTER_MS)
      return;
    const needles = seamNeedles(terminalRows(term));
    run(
      () => openConversation(fetchPage(id), needles),
      () => nothingOlderAtRef.current.set(id, Date.now()),
    );
  }, [api, cockpitTerminalId, termRef, fetchPage, run]);

  const loadOlder = useCallback((): void => {
    const loaded = conversationRef.current;
    const id = cockpitTerminalId;
    if (loaded === null || id === null || busyRef.current) return;
    if (loaded.from === 0 && loaded.nextBefore === null) return;
    if (loaded.from === 0) setLoadingOlder(true);
    run(
      () => olderConversation(loaded, fetchPage(id)),
      () => undefined,
    );
  }, [cockpitTerminalId, fetchPage, run]);

  const forget = useCallback((): void => {
    if (shownRef.current) return;
    generationRef.current++;
    busyRef.current = false;
    setConversation(null);
  }, []);

  const open = useCallback((): void => setShown(true), []);

  const close = useCallback((): void => {
    setShown(false);
    termRef.current?.focus();
  }, [termRef]);

  return {
    conversation,
    shown,
    loadingOlder,
    lookForOlder,
    forget,
    open,
    loadOlder,
    close,
  };
}
