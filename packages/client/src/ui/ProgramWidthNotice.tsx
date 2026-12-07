import { useTranslation } from "react-i18next";

export function ProgramWidthNotice({
  shown,
  onFix,
  onDismiss,
}: {
  shown: boolean;
  onFix(): void;
  onDismiss(): void;
}) {
  const { t } = useTranslation();
  if (!shown) return null;
  // Buttons keep focus in the terminal, which would otherwise report a focus out and in to the program.
  return (
    <div className="program-width-notice" role="status">
      <span>{t("terminal.programWidth.label")}</span>
      <button
        type="button"
        className="program-width-notice-fix"
        onMouseDown={(e) => e.preventDefault()}
        onClick={onFix}
        title={t("terminal.programWidth.fixHint")}
      >
        {t("terminal.programWidth.fix")}
      </button>
      <button
        type="button"
        className="program-width-notice-close"
        onMouseDown={(e) => e.preventDefault()}
        onClick={onDismiss}
        aria-label={t("terminal.programWidth.dismiss")}
      >
        ×
      </button>
    </div>
  );
}
