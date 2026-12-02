export const IME_INPUT_LOG_STORAGE_KEY = "zk.imeInputLog";
export const IME_INPUT_LOG_CAPACITY = 500;
export const IME_INPUT_LOG_VALUE_TAIL = 200;

const TEXTAREA_EVENTS = [
  "keydown",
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
  valueLength: number;
  valueTail: string;
  selectionStart: number | null;
  selectionEnd: number | null;
}

/** Keeps the most recent entries, dropping the oldest once `capacity` is reached. */
export class ImeInputLog {
  private readonly buffer: ImeInputLogEntry[] = [];

  constructor(private readonly capacity = IME_INPUT_LOG_CAPACITY) {}

  record(entry: ImeInputLogEntry): void {
    this.buffer.push(entry);
    if (this.buffer.length > this.capacity) this.buffer.shift();
  }

  entries(): ImeInputLogEntry[] {
    return [...this.buffer];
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

function describeEvent(ev: Event): Partial<ImeInputLogEntry> {
  if (ev instanceof KeyboardEvent) {
    return { key: ev.key, keyCode: ev.keyCode, isComposing: ev.isComposing };
  }
  if (ev instanceof CompositionEvent) return { data: ev.data };
  if (ev instanceof InputEvent) {
    return {
      inputType: ev.inputType,
      data: ev.data,
      isComposing: ev.isComposing,
    };
  }
  return {};
}

/**
 * Records, while `isEnabled()` holds, what xterm's hidden input textarea receives and what the
 * terminal sends on, so an intermittent IME input bug can be captured when it happens. Each entry
 * carries the textarea's contents at that moment (its tail), since xterm derives what it sends
 * from them.
 */
export function attachImeInputLog(
  textarea: HTMLTextAreaElement,
  log: ImeInputLog,
  isEnabled: () => boolean,
  now: () => Date = () => new Date(),
): { recordSent(data: string): void; detach(): void } {
  const record = (event: string, detail: Partial<ImeInputLogEntry>): void => {
    if (!isEnabled()) return;
    log.record({
      at: now().toISOString(),
      event,
      ...detail,
      valueLength: textarea.value.length,
      valueTail: textarea.value.slice(-IME_INPUT_LOG_VALUE_TAIL),
      selectionStart: textarea.selectionStart,
      selectionEnd: textarea.selectionEnd,
    });
  };
  const onEvent = (ev: Event): void => record(ev.type, describeEvent(ev));
  for (const type of TEXTAREA_EVENTS) {
    textarea.addEventListener(type, onEvent, true);
  }
  return {
    recordSent: (data) => record("sent", { data }),
    detach: () => {
      for (const type of TEXTAREA_EVENTS) {
        textarea.removeEventListener(type, onEvent, true);
      }
    },
  };
}
