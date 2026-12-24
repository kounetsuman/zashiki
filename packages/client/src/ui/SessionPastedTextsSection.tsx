import type { PastedText } from "@zashiki/shared";
import { useTranslation } from "react-i18next";

import { fmtImageTime } from "../session/session-images.js";
import { pastedTextsNewestFirst } from "../session/session-pasted-texts.js";
import { SessionInfoSection } from "./SessionInfoSection.js";

import "./SessionPastedTextsSection.css";

export interface SessionPastedTextsSectionProps {
  pastedTexts: readonly PastedText[];
  onCopy(pastedText: PastedText): void;
  onOpen(pastedText: PastedText): void;
}

/** The texts pasted into the active Claude Session, newest first, each with its first lines. */
export function SessionPastedTextsSection({
  pastedTexts,
  onCopy,
  onOpen,
}: SessionPastedTextsSectionProps) {
  const { t } = useTranslation();
  return (
    <SessionInfoSection>
      {pastedTexts.length === 0 ? (
        <p className="sis-empty">{t("footer.pastedTexts.empty")}</p>
      ) : (
        <ul className="pt-list">
          {pastedTextsNewestFirst(pastedTexts).map((pastedText) => (
            <PastedTextRow
              key={pastedText.key}
              pastedText={pastedText}
              onCopy={onCopy}
              onOpen={onOpen}
            />
          ))}
        </ul>
      )}
    </SessionInfoSection>
  );
}

function PastedTextRow({
  pastedText,
  onCopy,
  onOpen,
}: {
  pastedText: PastedText;
  onCopy(pastedText: PastedText): void;
  onOpen(pastedText: PastedText): void;
}) {
  const { t } = useTranslation();
  return (
    <li className="pt-row">
      <div className="pt-row-head">
        <span className="pt-row-text">
          <span className="pt-row-title">
            {t("footer.pastedTexts.rowTitle", {
              number: pastedText.pasteNumber,
              count: pastedText.lineCount,
            })}
          </span>
          <span className="pt-row-detail">
            {fmtImageTime(pastedText.timestamp)}
          </span>
        </span>
        <span className="pt-row-actions">
          <button
            type="button"
            className="sis-icon-button"
            aria-label={t("footer.pastedTexts.copy")}
            onClick={() => onCopy(pastedText)}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              content_copy
            </span>
          </button>
          <button
            type="button"
            className="sis-icon-button"
            aria-label={t("footer.pastedTexts.open")}
            onClick={() => onOpen(pastedText)}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              open_in_new
            </span>
          </button>
        </span>
      </div>
      {pastedText.preview.length > 0 && (
        <div className="pt-preview">
          {pastedText.preview.map((line, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: at most two lines that never reorder
            <span key={index} className="pt-preview-line">
              {line}
            </span>
          ))}
        </div>
      )}
    </li>
  );
}
