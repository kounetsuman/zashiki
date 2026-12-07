import { useTranslation } from "react-i18next";

/**
 * A view scrolled up can still show the prompt and a spinner, frozen; dimming it keeps that from
 * reading as a stalled live screen.
 */
export function PastScreenIndicator({
  past,
  onJumpToLatest,
  onWheel,
}: {
  past: boolean;
  onJumpToLatest(): void;
  onWheel(event: WheelEvent): void;
}) {
  const { t } = useTranslation();
  if (!past) return null;
  return (
    <div className="past-screen">
      <button
        type="button"
        className="past-screen-tag"
        // Keeps focus in the terminal, which would otherwise report a focus out and in to the program.
        onMouseDown={(e) => e.preventDefault()}
        onClick={onJumpToLatest}
        onWheel={(e) => onWheel(e.nativeEvent)}
        title={t("terminal.pastScreen.jumpHint")}
      >
        <span aria-hidden="true">↓</span> {t("terminal.pastScreen.label")}
      </button>
    </div>
  );
}
