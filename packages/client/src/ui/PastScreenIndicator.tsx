import { useTranslation } from "react-i18next";

/**
 * Dims and outlines a terminal scrolled up from its latest output, so a frozen prompt or spinner
 * reads as a past screen rather than a stalled one. The tag jumps back to the latest output.
 */
export function PastScreenIndicator({
  past,
  onJumpToLatest,
}: {
  past: boolean;
  onJumpToLatest(): void;
}) {
  const { t } = useTranslation();
  if (!past) return null;
  return (
    <div className="past-screen">
      <button
        type="button"
        className="past-screen-tag"
        onClick={onJumpToLatest}
        title={t("terminal.pastScreen.jumpHint")}
      >
        <span aria-hidden="true">↓</span> {t("terminal.pastScreen.label")}
      </button>
    </div>
  );
}
