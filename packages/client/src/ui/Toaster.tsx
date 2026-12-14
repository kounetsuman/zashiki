import type { Notification, NotificationLevel } from "@zashiki/shared";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  TOAST_MOTION_STYLE,
  useToastGlide,
  useToastStack,
} from "./toast-motion.js";

export interface ToasterProps {
  notifications: readonly Notification[];
  /** ms until a non-sticky toast auto-dismisses (default 6000). */
  autoHideMs?: number;
}

const LEVEL_ICON: Record<NotificationLevel, string> = {
  info: "info",
  warn: "warning",
  error: "error",
};

const toastKey = (n: Notification): string => n.id;

const LEADING_EMOJI =
  /^(?:(?![\u00A9\u00AE])\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}]|\uFE0F|\u200D)+\s*/u;

/** A toast shows only its level icon, so a server title's leading emoji is dropped. */
export function toastTitleText(title: string): string {
  return title.replace(LEADING_EMOJI, "") || title;
}

/**
 * Notifications that should currently be shown as toasts (pure function, for testing). Any toast is
 * hidden once it is in hidden (auto-dismissed or manually closed via ×); sticky ones differ only in
 * that they never auto-dismiss, so they stay up until closed by hand.
 */
export function visibleToasts(
  notifications: readonly Notification[],
  hidden: ReadonlySet<string>,
): Notification[] {
  return notifications.filter((n) => n.toast !== false && !hidden.has(n.id));
}

/**
 * Toast display stacked in a screen corner. Every toast can be closed with × (hides it in place);
 * non-sticky ones also auto-dismiss after a while. Closing only hides the toast — a server
 * notification stays in the NOTIFICATION view list (toast visibility != presence in the list); a
 * window-local one (`useLocalNotices`) exists only as a toast.
 */
export function Toaster({ notifications, autoHideMs = 6000 }: ToasterProps) {
  const { t } = useTranslation();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const live = new Set(notifications.map((n) => n.id));
    // Remove notifications that dropped from the list from hidden and the timers (so they can show again if they reappear).
    for (const [id, timer] of timers.current) {
      if (!live.has(id)) {
        clearTimeout(timer);
        timers.current.delete(id);
      }
    }
    setHidden((prev) => {
      const next = new Set([...prev].filter((id) => live.has(id)));
      return next.size === prev.size ? prev : next;
    });
    // Set an auto-dismiss timer for non-sticky, not-yet-dismissed ones (non-toast ones are excluded).
    for (const n of notifications) {
      if (n.toast === false) continue;
      if (n.sticky) continue;
      if (timers.current.has(n.id)) continue;
      const timer = setTimeout(() => {
        timers.current.delete(n.id);
        setHidden((prev) => new Set(prev).add(n.id));
      }, autoHideMs);
      timers.current.set(n.id, timer);
    }
  }, [notifications, autoHideMs]);

  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const timer of map.values()) clearTimeout(timer);
      map.clear();
    };
  }, []);

  const close = (id: string): void =>
    setHidden((prev) => new Set(prev).add(id));

  const stack = useToastStack(visibleToasts(notifications, hidden), toastKey);
  const stackRef = useRef<HTMLDivElement>(null);
  useToastGlide(stackRef, "bottom");
  if (stack.length === 0) return null;

  return (
    <div
      ref={stackRef}
      className="toaster"
      role="status"
      aria-live="polite"
      style={TOAST_MOTION_STYLE}
    >
      {stack.map(({ key, item: n, motion }) => (
        <div
          key={key}
          className={`toast toast-${n.level}`}
          data-toast-key={key}
          data-motion={motion}
          aria-hidden={motion === "exiting" || undefined}
          inert={motion === "exiting"}
        >
          <span
            className="material-symbols-outlined toast-icon"
            aria-hidden="true"
          >
            {LEVEL_ICON[n.level]}
          </span>
          <div className="toast-main">
            <div className="toast-title">{toastTitleText(n.title)}</div>
            {n.body !== null && n.body !== "" && (
              <div className="toast-body">{n.body}</div>
            )}
          </div>
          <button
            type="button"
            className="toast-close"
            aria-label={t("common.close")}
            title={t("common.close")}
            onClick={() => close(n.id)}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              close
            </span>
          </button>
        </div>
      ))}
    </div>
  );
}
