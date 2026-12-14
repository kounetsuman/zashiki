import type { ImeInputLogEntry } from "./ime-input-log.js";

const TERMINAL_INPUT_CLASS = "xterm-helper-textarea";

export function describeFocusTarget(target: EventTarget | null): string {
  if (!(target instanceof Element)) return "none";
  if (target === target.ownerDocument.body) return "body";
  const classes = Array.from(target.classList).slice(0, 2);
  const name = [target.tagName.toLowerCase(), ...classes].join(".");
  const slot = target.closest(".terminal-slot");
  if (slot === null) return name;
  // Not "shown": a Memo, Viewer or Diff tab can cover a slot that is not hidden.
  return `${name} in ${slot.closest("[hidden]") ? "hidden terminal slot" : "terminal slot"}`;
}

function isTextField(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

function isUnhiddenTerminalInput(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.classList.contains(TERMINAL_INPUT_CLASS) &&
    target.closest("[hidden]") === null
  );
}

/**
 * Records, while `isEnabled()` holds, where keyboard focus goes in the window: focus moves between
 * elements, the window itself losing and regaining focus, and keys that land anywhere but the input
 * of a terminal that is not hidden (those are recorded by the terminal itself, which cannot say
 * whether it was hidden).
 */
export function attachFocusLog(
  doc: Document,
  win: Window,
  log: { input(entry: ImeInputLogEntry): void },
  isEnabled: () => boolean,
  now: () => Date = () => new Date(),
): { detach(): void } {
  const record = (
    event: string,
    detail: Pick<ImeInputLogEntry, "target" | "relatedTarget" | "key">,
  ): void => {
    if (!isEnabled()) return;
    log.input({
      at: now().toISOString(),
      event,
      ...detail,
      valueLength: 0,
      valueTail: "",
      selectionStart: null,
      selectionEnd: null,
    });
  };
  const onFocusMove = (ev: FocusEvent): void =>
    record(ev.type, {
      target: describeFocusTarget(ev.target),
      relatedTarget: describeFocusTarget(ev.relatedTarget),
    });
  const onWindowBlur = (): void =>
    record("window-blur", { target: describeFocusTarget(doc.activeElement) });
  const onWindowFocus = (): void =>
    record("window-focus", { target: describeFocusTarget(doc.activeElement) });
  const onKeyDown = (ev: KeyboardEvent): void => {
    if (isUnhiddenTerminalInput(ev.target)) return;
    record("keydown-elsewhere", {
      target: describeFocusTarget(ev.target),
      ...(isTextField(ev.target) ? {} : { key: ev.key }),
    });
  };
  doc.addEventListener("focusin", onFocusMove, true);
  doc.addEventListener("focusout", onFocusMove, true);
  doc.addEventListener("keydown", onKeyDown, true);
  win.addEventListener("blur", onWindowBlur);
  win.addEventListener("focus", onWindowFocus);
  return {
    detach: () => {
      doc.removeEventListener("focusin", onFocusMove, true);
      doc.removeEventListener("focusout", onFocusMove, true);
      doc.removeEventListener("keydown", onKeyDown, true);
      win.removeEventListener("blur", onWindowBlur);
      win.removeEventListener("focus", onWindowFocus);
    },
  };
}
