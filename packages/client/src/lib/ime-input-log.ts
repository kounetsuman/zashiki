export const IME_INPUT_LOG_STORAGE_KEY = "zk.imeInputLog";
export const IME_INPUT_LOG_VALUE_TAIL = 200;

const TEXTAREA_EVENTS = [
  "keydown",
  "keypress",
  "keyup",
  "compositionstart",
  "compositionupdate",
  "compositionend",
  "beforeinput",
  "input",
] as const;

export interface ImeInputLogEntry {
  at: string;
  event: string;
  key?: string;
  keyCode?: number;
  isComposing?: boolean;
  inputType?: string;
  data?: string | null;
  dataLength?: number;
  valueLength: number;
  valueTail: string;
  selectionStart: number | null;
  selectionEnd: number | null;
  target?: string;
  relatedTarget?: string;
}

export function readLocalStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function isImeInputLogEnabled(
  storage: Pick<Storage, "getItem"> | null,
): boolean {
  try {
    return storage?.getItem(IME_INPUT_LOG_STORAGE_KEY) === "on";
  } catch {
    return false;
  }
}

export function setImeInputLogEnabled(
  storage: Pick<Storage, "removeItem" | "setItem"> | null,
  enabled: boolean,
): void {
  try {
    if (enabled) storage?.setItem(IME_INPUT_LOG_STORAGE_KEY, "on");
    else storage?.removeItem(IME_INPUT_LOG_STORAGE_KEY);
  } catch {
    // Left as it was: the switch reads back what is stored.
  }
}

function describeEvent(ev: Event): Partial<ImeInputLogEntry> {
  if (ev instanceof KeyboardEvent) {
    return { key: ev.key, keyCode: ev.keyCode, isComposing: ev.isComposing };
  }
  if (ev instanceof CompositionEvent) {
    return { data: ev.data.slice(-IME_INPUT_LOG_VALUE_TAIL) };
  }
  if (ev instanceof InputEvent) {
    return {
      inputType: ev.inputType,
      data: ev.data?.slice(-IME_INPUT_LOG_VALUE_TAIL) ?? null,
      isComposing: ev.isComposing,
    };
  }
  return {};
}

/**
 * Records, while `isEnabled()` holds, what xterm's hidden input textarea receives and what the
 * terminal sends on, so an intermittent IME input bug can be captured when it happens. Each entry
 * carries the textarea's contents at that moment (its tail), since xterm derives what it sends
 * from them. Events are caught while capturing on `root`, an ancestor of the textarea, so each is
 * recorded before xterm's own listeners on the textarea send anything in response.
 */
export function attachImeInputLog(
  root: HTMLElement,
  textarea: HTMLTextAreaElement,
  log: { input(entry: ImeInputLogEntry): void },
  isEnabled: () => boolean,
  now: () => Date = () => new Date(),
): { recordSent(data: string): void; detach(): void } {
  const record = (event: string, detail: Partial<ImeInputLogEntry>): void => {
    if (!isEnabled()) return;
    log.input({
      at: now().toISOString(),
      event,
      ...detail,
      valueLength: textarea.value.length,
      valueTail: textarea.value.slice(-IME_INPUT_LOG_VALUE_TAIL),
      selectionStart: textarea.selectionStart,
      selectionEnd: textarea.selectionEnd,
    });
  };
  const onEvent = (ev: Event): void => {
    if (ev.target === textarea) record(ev.type, describeEvent(ev));
  };
  for (const type of TEXTAREA_EVENTS) {
    root.addEventListener(type, onEvent, true);
  }
  return {
    recordSent: (data) =>
      record("sent", {
        data: data.slice(-IME_INPUT_LOG_VALUE_TAIL),
        dataLength: data.length,
      }),
    detach: () => {
      for (const type of TEXTAREA_EVENTS) {
        root.removeEventListener(type, onEvent, true);
      }
    },
  };
}
