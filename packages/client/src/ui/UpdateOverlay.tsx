import { useRef } from "react";
import { useTranslation } from "react-i18next";

import { useWindowBlockingOverlay } from "./useWindowBlockingOverlay.js";

/**
 * Covers the whole window from the Update press until the update helper closes the app, so nothing is
 * clicked or typed into an app that is about to go away. An update that ends without closing the app
 * unmounts it, and focus returns where it was. Render it beside the page root, not inside it: the
 * page is made inert so a drop, an IME commit or a programmatic focus cannot reach it either.
 */
export function UpdateOverlay(): React.JSX.Element {
  const { t } = useTranslation();
  const overlayRef = useRef<HTMLDivElement>(null);
  useWindowBlockingOverlay(overlayRef, { inertSiblings: true });

  return (
    <div
      ref={overlayRef}
      className="update-overlay"
      role="dialog"
      aria-modal="true"
      aria-busy="true"
      aria-label={t("update.preparing")}
      tabIndex={-1}
    >
      <span className="loading-spinner update-overlay-spinner" />
      <span className="update-overlay-title">{t("update.preparing")}</span>
      <span className="update-overlay-detail">
        {t("update.preparingDetail")}
      </span>
    </div>
  );
}
