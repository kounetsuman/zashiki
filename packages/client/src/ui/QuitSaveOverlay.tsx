import { useRef } from "react";
import { useTranslation } from "react-i18next";

import { useWindowBlockingOverlay } from "./useWindowBlockingOverlay.js";

/**
 * Covers the whole window while the shell's quit-time Memo save is in flight, so the app reads as
 * busy rather than frozen. It blocks keystrokes as well as clicks: the flush keeps saving until the
 * buffer reads clean, so edits typed on top of it would queue further writes and push the answer past
 * the shell's wait — and a shortcut like Cmd+W would act on the app mid-quit. Focus goes back when it
 * closes because a quit can still be called off (the shell asks again about running sessions).
 *
 * It has no controls of its own — the way out of a save that never finishes is the shell's native
 * dialog, which still reaches the user when the window is the unresponsive part.
 */
export function QuitSaveOverlay(): React.JSX.Element {
  const { t } = useTranslation();
  const overlayRef = useRef<HTMLDivElement>(null);
  useWindowBlockingOverlay(overlayRef);

  return (
    <div
      ref={overlayRef}
      className="quit-save-overlay"
      role="dialog"
      aria-modal="true"
      aria-busy="true"
      aria-label={t("quitSave.saving")}
      tabIndex={-1}
    >
      <div className="quit-save-box">
        <span className="loading-spinner" />
        <span className="quit-save-text">{t("quitSave.saving")}</span>
      </div>
    </div>
  );
}
