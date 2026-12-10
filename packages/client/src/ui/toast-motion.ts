import type React from "react";
import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/** How long a toast takes to slide in, and the others to glide to their new place. */
export const TOAST_ENTER_MS = 200;

/** How long a closed toast takes to slide out before it leaves. */
export const TOAST_EXIT_MS = 150;

/** Hands the durations to the stylesheet so the CSS animations and the timers agree. */
export const TOAST_MOTION_STYLE = {
  "--toast-enter-ms": `${TOAST_ENTER_MS}ms`,
  "--toast-exit-ms": `${TOAST_EXIT_MS}ms`,
} as React.CSSProperties;

export type ToastMotion = "entering" | "exiting";

export interface ToastSlot<T> {
  key: string;
  item: T;
  /** Absent once the toast has settled. */
  motion?: ToastMotion;
}

/**
 * The toasts to render: those in `shown` (new ones entering) plus those that just left, kept where
 * they were as exiting. Returns `prev` itself when nothing changed.
 */
export function mergeToastStack<T>(
  prev: readonly ToastSlot<T>[],
  shown: readonly T[],
  keyOf: (item: T) => string,
): ToastSlot<T>[] {
  const prevByKey = new Map(prev.map((s) => [s.key, s]));
  const next: ToastSlot<T>[] = shown.map((item) => {
    const key = keyOf(item);
    const was = prevByKey.get(key);
    const motion =
      was === undefined || was.motion === "exiting" ? "entering" : was.motion;
    return { key, item, motion };
  });
  const listed = new Set(next.map((s) => s.key));
  let insertAt = 0;
  for (const s of prev) {
    if (listed.has(s.key)) {
      insertAt = next.findIndex((n) => n.key === s.key) + 1;
      continue;
    }
    next.splice(insertAt, 0, { ...s, motion: "exiting" });
    insertAt += 1;
  }
  const unchanged =
    next.length === prev.length &&
    next.every(
      (s, i) =>
        s.key === prev[i]?.key &&
        s.item === prev[i]?.item &&
        s.motion === prev[i]?.motion,
    );
  return unchanged ? (prev as ToastSlot<T>[]) : next;
}

/** Ends `motion` for the toast `key`: an exiting toast leaves, an entering one settles. */
export function settleToastStack<T>(
  stack: readonly ToastSlot<T>[],
  key: string,
  motion: ToastMotion,
): ToastSlot<T>[] {
  const slot = stack.find((s) => s.key === key);
  if (slot?.motion !== motion) return stack as ToastSlot<T>[];
  if (motion === "exiting") return stack.filter((s) => s !== slot);
  return stack.map((s) => (s === slot ? { key: s.key, item: s.item } : s));
}

/** Keeps closed toasts mounted while they slide out, and marks new ones while they slide in. */
export function useToastStack<T>(
  shown: readonly T[],
  keyOf: (item: T) => string,
): ToastSlot<T>[] {
  const [stack, setStack] = useState<ToastSlot<T>[]>(() =>
    mergeToastStack([], shown, keyOf),
  );
  const timers = useRef(
    new Map<
      string,
      { motion: ToastMotion; timer: ReturnType<typeof setTimeout> }
    >(),
  );

  useLayoutEffect(() => {
    setStack((prev) => mergeToastStack(prev, shown, keyOf));
  });

  useEffect(() => {
    for (const { key, motion } of stack) {
      if (motion === undefined) continue;
      const running = timers.current.get(key);
      if (running?.motion === motion) continue;
      if (running) clearTimeout(running.timer);
      const timer = setTimeout(
        () => {
          timers.current.delete(key);
          setStack((prev) => settleToastStack(prev, key, motion));
        },
        motion === "entering" ? TOAST_ENTER_MS : TOAST_EXIT_MS,
      );
      timers.current.set(key, { motion, timer });
    }
  }, [stack]);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const { timer } of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  return stack;
}

function reducedMotion(): boolean {
  return (
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false
  );
}

/** The vertical offset a running glide currently adds to `el`. */
function glideOffset(el: HTMLElement): number {
  return new DOMMatrix(getComputedStyle(el).transform).m42;
}

/** Moves smaller than this are measurement noise, not a toast changing place. */
const GLIDE_MIN_PX = 0.5;

/**
 * Glides each toast (found by `data-toast-key`) that moved within the stack from its old place to
 * its new one. Positions are measured from the stack's fixed edge (`anchor`), so a bottom stack
 * growing upward moves its older toasts while a window resize moves none.
 */
export function useToastGlide(
  stackRef: RefObject<HTMLElement | null>,
  anchor: "top" | "bottom",
): void {
  const tops = useRef(new Map<string, number>());
  const glides = useRef(new WeakMap<HTMLElement, Animation>());

  useLayoutEffect(() => {
    const stackEl = stackRef.current;
    const next = new Map<string, number>();
    if (stackEl === null) {
      tops.current = next;
      return;
    }
    const stackRect = stackEl.getBoundingClientRect();
    const edge = anchor === "bottom" ? stackRect.bottom : stackRect.top;
    for (const el of stackEl.querySelectorAll<HTMLElement>(
      ":scope > [data-toast-key]",
    )) {
      if (typeof el.animate !== "function") continue;
      const key = el.dataset.toastKey ?? "";
      const offset = glideOffset(el);
      const top = el.getBoundingClientRect().top - offset - edge;
      const before = tops.current.get(key);
      if (before !== undefined && Math.abs(before - top) < GLIDE_MIN_PX) {
        next.set(key, before);
        continue;
      }
      next.set(key, top);
      if (
        before === undefined ||
        el.dataset.motion === "exiting" ||
        reducedMotion()
      )
        continue;
      glides.current.get(el)?.cancel();
      glides.current.set(
        el,
        el.animate(
          [
            { transform: `translateY(${before - top + offset}px)` },
            { transform: "none" },
          ],
          { duration: TOAST_ENTER_MS, easing: "ease-out", composite: "add" },
        ),
      );
    }
    tops.current = next;
  });
}
