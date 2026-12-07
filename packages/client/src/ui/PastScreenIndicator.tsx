import { useTranslation } from "react-i18next";

/**
 * Fades the edges with more history beyond them. A view scrolled up can still show the prompt and a
 * spinner, frozen; the tag keeps that from reading as a stalled live screen.
 */
export function PastScreenIndicator({
  past,
  fadedEdges,
  onJumpToLatest,
  onWheel,
}: {
  past: boolean;
  fadedEdges: { top: boolean; bottom: boolean };
  onJumpToLatest(): void;
  onWheel(event: WheelEvent): void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {fadedEdges.top && <div className="terminal-edge-fade" data-edge="top" />}
      {fadedEdges.bottom && (
        <div className="terminal-edge-fade" data-edge="bottom" />
      )}
      {past && (
        <div className="past-screen">
          <button
            type="button"
            className="past-screen-tag"
            // Keeps focus in the terminal, which would otherwise report a focus out and in to the program.
            onMouseDown={(e) => e.preventDefault()}
            onClick={onJumpToLatest}
            onWheel={(e) => onWheel(e.nativeEvent)}
            title={t("terminal.pastScreen.jumpHint")}
            aria-label={t("terminal.pastScreen.jumpHint")}
          >
            <span aria-hidden="true">↓</span> {t("terminal.pastScreen.label")}
          </button>
        </div>
      )}
    </>
  );
}
