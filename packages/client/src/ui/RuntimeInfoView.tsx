import type {
  ClaudeInstall,
  RuntimeUpdateStatusMessage,
} from "@zashiki/shared";
import { useTranslation } from "react-i18next";

export interface RuntimeInfoViewProps {
  /** Detected Claude Code CLI installations (from runtime.info), active first. */
  installs: ClaudeInstall[];
  /** Latest runtime.update progress, or null before any update was triggered. */
  updateStatus: Omit<RuntimeUpdateStatusMessage, "t"> | null;
  /** Rescan the machine (sends runtime.query). */
  onRefresh(): void;
  /** Update the active native install (sends runtime.update). */
  onUpdate(): void;
}

/**
 * The Claude Code CLI installations on this machine (the SETTINGS "Claude Code" tab), one row each with
 * an in use / not in use badge. Offers an in-app update only for a native install in use; other methods
 * show the command to run by hand.
 */
export function RuntimeInfoView({
  installs,
  updateStatus,
  onRefresh,
  onUpdate,
}: RuntimeInfoViewProps) {
  const { t } = useTranslation();
  const active = installs.find((install) => install.isActive);
  const updating = updateStatus?.state === "running";

  return (
    <>
      {installs.length === 0 ? (
        <p className="settings-row-hint">{t("runtime.empty")}</p>
      ) : (
        <ul className="runtime-install-list">
          {installs.map((install) => (
            <li key={install.path} className="settings-row runtime-install">
              <div className="settings-row-text">
                <span className="runtime-install-head">
                  <span className="settings-row-name">
                    {t(`runtime.method.${install.method}`)}
                  </span>
                  <span
                    className={`runtime-badge${install.isActive ? " is-active" : ""}`}
                  >
                    {install.isActive
                      ? t("runtime.active")
                      : t("runtime.inactive")}
                  </span>
                </span>
                <code className="runtime-path">{install.path}</code>
              </div>
              <span className="runtime-version">
                {install.version ?? t("runtime.versionUnknown")}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="runtime-actions">
        {active?.method === "native" && (
          <button
            type="button"
            className="settings-button"
            disabled={updating}
            onClick={onUpdate}
          >
            {t("runtime.update")}
          </button>
        )}
        <button
          type="button"
          className="settings-button-ghost"
          onClick={onRefresh}
        >
          {t("runtime.refresh")}
        </button>
      </div>
      {active !== undefined && active.method !== "native" && (
        <span className="settings-row-hint">
          {t(
            `runtime.manualUpdate.${active.method === "volta" ? "npm_global" : active.method}`,
          )}
        </span>
      )}
      {updateStatus !== null && (
        <span className="settings-update-status" aria-live="polite">
          {updateStatus.state === "running" && t("runtime.updateRunning")}
          {updateStatus.state === "done" && t("runtime.updateDone")}
          {updateStatus.state === "unsupported" &&
            t("runtime.updateUnsupported")}
          {updateStatus.state === "failed" &&
            t("runtime.updateFailed", { detail: updateStatus.detail ?? "" })}
        </span>
      )}
    </>
  );
}
