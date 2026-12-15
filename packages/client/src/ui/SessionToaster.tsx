import { notifyCategoryForKind } from "@zashiki/shared";
import { useRef } from "react";
import { useTranslation } from "react-i18next";

import {
  type SessionToast,
  visibleSessionToasts,
} from "../state/session-toast-model.js";
import { notifyKindGlyph } from "./notification-glyph.js";
import {
  TOAST_MOTION_STYLE,
  useToastGlide,
  useToastStack,
} from "./toast-motion.js";

const toastKey = (toast: SessionToast): string => toast.cockpitTerminalId;

export interface SessionToasterProps {
  toasts: readonly SessionToast[];
  /** Brings the tab to front and selects the toast's terminal. */
  onActivate: (cockpitTerminalId: string) => void;
  /** Dismisses the toast without selecting (× button). */
  onDismiss: (cockpitTerminalId: string) => void;
  /** Toasts shown at once (the notification settings' `maxVisibleToasts`). */
  max: number;
}

/**
 * Persistent, click-to-focus toasts for Claude Code waiting/done events, stacked in a screen corner.
 * A toast stays until its terminal is activated (click or selection) or dismissed by hand; extras
 * beyond {@link max} stay queued and surface as visible ones clear.
 */
export function SessionToaster({
  toasts,
  onActivate,
  onDismiss,
  max,
}: SessionToasterProps) {
  const { t } = useTranslation();
  const stack = useToastStack(visibleSessionToasts(toasts, max), toastKey);
  const stackRef = useRef<HTMLDivElement>(null);
  useToastGlide(stackRef, "top");
  if (stack.length === 0) return null;

  return (
    <div
      ref={stackRef}
      className="session-toaster"
      role="status"
      aria-live="polite"
      style={TOAST_MOTION_STYLE}
    >
      {stack.map(({ key, item: toast, motion }) => (
        <div
          key={key}
          className={`toast session-toast tone-${notifyKindGlyph(toast.kind).tone}`}
          data-toast-key={key}
          data-motion={motion}
          aria-hidden={motion === "exiting" || undefined}
          inert={motion === "exiting"}
        >
          <button
            type="button"
            className="session-toast-main"
            title={t("notification.activate")}
            onClick={() => onActivate(toast.cockpitTerminalId)}
          >
            <span className="session-toast-status">
              <span
                className="material-symbols-outlined toast-glyph"
                aria-hidden="true"
              >
                {notifyKindGlyph(toast.kind).icon}
              </span>
              {t(`notification.${notifyCategoryForKind(toast.kind) ?? "done"}`)}
            </span>
            {toast.org !== "" && (
              <span className="session-toast-org">{toast.org}</span>
            )}
            {toast.title !== null && toast.title !== "" && (
              <span className="session-toast-title">{toast.title}</span>
            )}
          </button>
          <button
            type="button"
            className="toast-close"
            aria-label={t("common.close")}
            title={t("common.close")}
            onClick={() => onDismiss(toast.cockpitTerminalId)}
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
