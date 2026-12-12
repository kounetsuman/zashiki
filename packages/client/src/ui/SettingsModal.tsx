import type {
  ClaudeInstall,
  DashboardSettings,
  FileSizeLimits,
  FooterThresholds,
  HooksStatusMessage,
  NotificationSettings,
  PhotosReceiver,
  RuntimeUpdateStatusMessage,
  StallRules,
  UpdateCheckResultMessage,
} from "@zashiki/shared";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { type Locale, SUPPORTED_LOCALES } from "../i18n/detect.js";
import { DashboardSettingsField } from "./DashboardSettingsField.js";
import { FileSizeLimitsField } from "./FileSizeLimitsField.js";
import { FooterThresholdsField } from "./FooterThresholdsField.js";
import { LiveTerminalMemoryField } from "./LiveTerminalMemoryField.js";
import { LogFilesField, RecordInputField } from "./LogFilesField.js";
import { Modal } from "./Modal.js";
import { NotificationSettingsField } from "./NotificationSettingsField.js";
import { OrgAppearanceEditor } from "./OrgAppearanceEditor.js";
import { PhotoReceiverSettingsField } from "./PhotoReceiverSettingsField.js";
import { RuntimeInfoView } from "./RuntimeInfoView.js";
import { StallRulesField } from "./StallRulesField.js";
import "./SettingsModal.css";
import {
  UnsavedChangesBar,
  UnsavedChangesProvider,
  UnsavedField,
} from "./unsaved-changes.js";
import {
  DEFAULT_XTERM_RENDERER,
  type XtermRenderer,
} from "./xterm-renderer.js";

type UpdateCheckState =
  | { phase: "idle" }
  | { phase: "checking" }
  | { phase: "available"; version: string | null }
  | { phase: "upToDate" }
  | { phase: "error" };

type SettingsTab =
  | "general"
  | "organizations"
  | "notifications"
  | "phonePhotos"
  | "claudeCode"
  | "developer";

export interface SettingsModalProps {
  /** Current display language (i18n.language). */
  language: string;
  /** Apply the language and persist it to config.json (Save). */
  onSaveLanguage(language: Locale): void;
  /**
   * Current terminal font size (px). When omitted, the font-size field is not shown
   * (keeps the modal usable without the terminal font-size wiring, e.g. in isolated tests).
   */
  fontSize?: number;
  /** Enlarge the terminal font by one step (A+). */
  onIncreaseFontSize?(): void;
  /** Shrink the terminal font by one step (A-). */
  onDecreaseFontSize?(): void;
  /** Reset the terminal font to the default size. */
  onResetFontSize?(): void;
  /** Whether A+ is still available (false at the maximum). */
  canIncreaseFontSize?: boolean;
  /** Whether A- is still available (false at the minimum). */
  canDecreaseFontSize?: boolean;
  /** Whether Reset is meaningful (false when already at the default size). */
  canResetFontSize?: boolean;
  /** Open the "add org" modal (shared with the SESSION LIST header). Omit to hide the entry. */
  onAddOrg?(): void;
  /** Orgs listed in the appearance editor (display order). Omit to hide it. */
  orgs?: string[];
  /** org → display alias, for labeling the appearance rows. */
  orgAliases?: Record<string, string>;
  /** org → explicit color from repos.conf, for the appearance rows' swatches. */
  orgColors?: Record<string, string>;
  /** Set an org's color (a blank value resets to automatic). Omit (with `onSaveAlias`) to hide the appearance editor. */
  onSaveColor?(org: string, color: string): void;
  /** Set an org's alias (a blank value resets to the identity). Omit (with `onSaveColor`) to hide the appearance editor. */
  onSaveAlias?(org: string, alias: string): void;
  /**
   * Run an on-demand update check (sends `update.check` and resolves with the server's reply).
   * Omit to hide the entry (e.g. in isolated tests without a control channel).
   */
  onCheckForUpdates?(): Promise<UpdateCheckResultMessage>;
  /** Whether the clipboard-edit modal appears on a multi-line Cmd+C. Omit to hide the toggle. */
  clipboardEditModal?: boolean;
  onSetClipboardEditModal?(enabled: boolean): void;
  /** Whether the account-usage footer bridge is opted in. Omit to hide the toggle. */
  accountUsage?: boolean;
  onSetAccountUsage?(enabled: boolean): void;
  /** Whether the pinned Memo tab is enabled. Omit to hide the toggle. */
  memoEnabled?: boolean;
  onSetMemoEnabled?(enabled: boolean): void;
  /** Current external editor command (config.json `editor`; empty when unset). Omit to hide the field. */
  editor?: string;
  /** Persist the editor command (Save). A blank value clears it back to the ZK_EDITOR / cursor -g fallback. */
  onSaveEditor?(command: string): void;
  /** How large a file the Viewer opens. Omit (with the handler) to hide the section. */
  fileSizeLimits?: FileSizeLimits;
  /** Persist the Viewer file-size limits (Save). */
  onSaveFileSizeLimits?(limits: FileSizeLimits): void;
  /** Share of this machine's memory for terminals kept live in the background. Omit (with the handler) to hide the field. */
  liveTerminalMemoryPercent?: number;
  /** This machine's physical memory; null when unknown. */
  machineMemoryBytes?: number | null;
  /** Persist the share of memory for background terminals (Save). */
  onSaveLiveTerminalMemoryPercent?(percent: number): void;
  /** How large one log file grows, in MB. Omit (with the handler) to hide the field. */
  logFileMaxMb?: number;
  /** Persist how large one log file grows (Save). */
  onSaveLogFileMaxMb?(maxMb: number): void;
  /** Current dashboard page settings. Omit (with the handler) to hide the section. */
  dashboard?: DashboardSettings;
  /** Persist the dashboard page settings (Save). A blank address turns the feature off. */
  onSaveDashboard?(dashboard: DashboardSettings): void;
  /** Current status-footer severity thresholds. Omit (with the handler) to hide the section. */
  footerThresholds?: FooterThresholds;
  /** Persist the status-footer severity thresholds (Save). */
  onSaveFooterThresholds?(thresholds: FooterThresholds): void;
  /** When a background task counts as stalled. Omit (with the handler) to hide the section. */
  stallRules?: StallRules;
  /** Persist the stall rules (Save). */
  onSaveStallRules?(rules: StallRules): void;
  /** Current per-category notification switches. Omit (with the handler) to hide the section. */
  notificationSettings?: NotificationSettings;
  /** Persist the per-category notification switches (applied live). */
  onSetNotifications?(settings: NotificationSettings): void;
  /** The receiver for phone photos. Omit the handlers to hide the tab. */
  photoReceiver?: PhotosReceiver | null;
  onSetPhotoReceiver?(enabled: boolean): void;
  onRenewPhotoToken?(): void;
  /** Current Claude Code integration status (from hooks.status). Omit to hide the toggle. */
  hooksStatus?: Omit<HooksStatusMessage, "t">;
  /** Install (true) or remove (false) the integration (hooks.register / hooks.unregister). */
  onSetHooksRegistered?(register: boolean): void;
  /** Detected Claude Code CLI installations (from runtime.info). Omit (with the handlers) to hide the tab. */
  runtimeInstalls?: ClaudeInstall[];
  /** Latest runtime.update progress (from runtime.update.status); null before any update. */
  runtimeUpdateStatus?: Omit<RuntimeUpdateStatusMessage, "t"> | null;
  /** Rescan for Claude Code installations (runtime.query). Omit (with `onUpdateRuntime`) to hide the tab. */
  onRefreshRuntime?(): void;
  /** Update the active native install (runtime.update). */
  onUpdateRuntime?(): void;
  /** Current xterm renderer. Omit to hide the renderer field (e.g. in isolated tests). */
  renderer?: XtermRenderer;
  onSetRenderer?(renderer: XtermRenderer): void;
  /** Open the WebView inspector. Omit outside Tauri (the button is then hidden). */
  onOpenDevtools?(): void;
  /** Open the in-app debug panel. Omit to hide the entry. */
  onOpenDebugPanel?(): void;
  /** Reopen the first-run welcome onboarding. Omit to hide the entry. */
  onShowOnboarding?(): void;
  /** Dismiss the modal (Escape, backdrop click, or the close button). */
  onClose(): void;
}

function toLocale(lang: string): Locale {
  return lang === "ja" ? "ja" : "en";
}

/**
 * Settings modal opened from the footer gear, sized to 80% of the window with a scrollable body. A
 * right-side menu switches between a General panel (display language, terminal font size, updates,
 * integration toggles, external editor), an Organizations panel (add org and per-org color/alias), a
 * Notifications panel (per-category show/sound/preset plus a sound preview), and a
 * Developer mode panel (renderer switch, DevTools, debug panel). All panels stay mounted so unsaved
 * drafts survive a switch.
 */
export function SettingsModal({
  language,
  onSaveLanguage,
  fontSize,
  onIncreaseFontSize,
  onDecreaseFontSize,
  onResetFontSize,
  canIncreaseFontSize = true,
  canDecreaseFontSize = true,
  canResetFontSize = true,
  onAddOrg,
  orgs,
  orgAliases,
  orgColors,
  onSaveColor,
  onSaveAlias,
  onCheckForUpdates,
  clipboardEditModal,
  onSetClipboardEditModal,
  accountUsage,
  onSetAccountUsage,
  memoEnabled,
  onSetMemoEnabled,
  editor,
  onSaveEditor,
  fileSizeLimits,
  onSaveFileSizeLimits,
  liveTerminalMemoryPercent,
  machineMemoryBytes = null,
  onSaveLiveTerminalMemoryPercent,
  logFileMaxMb,
  onSaveLogFileMaxMb,
  dashboard,
  onSaveDashboard,
  footerThresholds,
  onSaveFooterThresholds,
  stallRules,
  onSaveStallRules,
  notificationSettings,
  onSetNotifications,
  photoReceiver,
  onSetPhotoReceiver,
  onRenewPhotoToken,
  hooksStatus,
  onSetHooksRegistered,
  runtimeInstalls,
  runtimeUpdateStatus,
  onRefreshRuntime,
  onUpdateRuntime,
  renderer,
  onSetRenderer,
  onOpenDevtools,
  onOpenDebugPanel,
  onShowOnboarding,
  onClose,
}: SettingsModalProps) {
  const { t } = useTranslation();
  const current = toLocale(language);
  const [draft, setDraft] = useState<Locale>(current);
  // Follow the draft when the language changes externally (config.sync).
  useEffect(() => setDraft(current), [current]);

  const currentEditor = editor ?? "";
  const [editorDraft, setEditorDraft] = useState(currentEditor);
  // Follow the persisted value when it changes externally (config.sync echoes the trimmed/cleared value).
  useEffect(() => setEditorDraft(currentEditor), [currentEditor]);

  const [updateCheck, setUpdateCheck] = useState<UpdateCheckState>({
    phase: "idle",
  });
  const runUpdateCheck = (): void => {
    if (onCheckForUpdates === undefined || updateCheck.phase === "checking") {
      return;
    }
    setUpdateCheck({ phase: "checking" });
    onCheckForUpdates().then(
      (result) =>
        setUpdateCheck(
          result.status === "available"
            ? { phase: "available", version: result.version }
            : { phase: result.status },
        ),
      () => setUpdateCheck({ phase: "error" }),
    );
  };

  const [tab, setTab] = useState<SettingsTab>("general");

  return (
    <Modal
      title={t("view.settings")}
      closeLabel={t("settings.close")}
      onClose={onClose}
      className="settings-modal"
    >
      <UnsavedChangesProvider>
        <div className="modal-main">
          <div className="modal-nav" role="tablist" aria-orientation="vertical">
            <button
              type="button"
              role="tab"
              id="settings-tab-general"
              aria-selected={tab === "general"}
              aria-controls="settings-panel-general"
              className={`modal-nav-item${tab === "general" ? " is-active" : ""}`}
              onClick={() => setTab("general")}
            >
              {t("settings.tabGeneral")}
            </button>
            <button
              type="button"
              role="tab"
              id="settings-tab-organizations"
              aria-selected={tab === "organizations"}
              aria-controls="settings-panel-organizations"
              className={`modal-nav-item${tab === "organizations" ? " is-active" : ""}`}
              onClick={() => setTab("organizations")}
            >
              {t("settings.tabOrganizations")}
            </button>
            <button
              type="button"
              role="tab"
              id="settings-tab-notifications"
              aria-selected={tab === "notifications"}
              aria-controls="settings-panel-notifications"
              className={`modal-nav-item${tab === "notifications" ? " is-active" : ""}`}
              onClick={() => setTab("notifications")}
            >
              {t("settings.tabNotifications")}
            </button>
            {onSetPhotoReceiver !== undefined &&
              onRenewPhotoToken !== undefined && (
                <button
                  type="button"
                  role="tab"
                  id="settings-tab-phone-photos"
                  aria-selected={tab === "phonePhotos"}
                  aria-controls="settings-panel-phone-photos"
                  className={`modal-nav-item${tab === "phonePhotos" ? " is-active" : ""}`}
                  onClick={() => setTab("phonePhotos")}
                >
                  {t("settings.tabPhonePhotos")}
                </button>
              )}
            {onRefreshRuntime !== undefined &&
              onUpdateRuntime !== undefined && (
                <button
                  type="button"
                  role="tab"
                  id="settings-tab-claude-code"
                  aria-selected={tab === "claudeCode"}
                  aria-controls="settings-panel-claude-code"
                  className={`modal-nav-item${tab === "claudeCode" ? " is-active" : ""}`}
                  onClick={() => setTab("claudeCode")}
                >
                  {t("settings.tabClaudeCode")}
                </button>
              )}
            <button
              type="button"
              role="tab"
              id="settings-tab-developer"
              aria-selected={tab === "developer"}
              aria-controls="settings-panel-developer"
              className={`modal-nav-item${tab === "developer" ? " is-active" : ""}`}
              onClick={() => setTab("developer")}
            >
              {t("settings.tabDeveloper")}
            </button>
          </div>
          <div
            className="modal-body scrollbar-persistent"
            role="tabpanel"
            id="settings-panel-general"
            aria-labelledby="settings-tab-general"
            hidden={tab !== "general"}
          >
            <label className="settings-field">
              <span className="settings-label">{t("settings.language")}</span>
              <select
                className="settings-select"
                value={draft}
                onChange={(e) => setDraft(toLocale(e.target.value))}
              >
                {SUPPORTED_LOCALES.map((loc) => (
                  <option key={loc} value={loc}>
                    {t(`settings.languageOption.${loc}`)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="settings-save"
              disabled={draft === current}
              onClick={() => onSaveLanguage(draft)}
            >
              {t("settings.save")}
            </button>
            <UnsavedField
              id="language"
              dirty={draft !== current}
              save={() => onSaveLanguage(draft)}
              discard={() => setDraft(current)}
            />
            {fontSize !== undefined && (
              <fieldset className="settings-field font-size-field">
                <legend className="settings-label">
                  {t("settings.fontSize")}
                </legend>
                <div className="font-size-controls">
                  <button
                    type="button"
                    className="font-size-button"
                    aria-label={t("settings.fontSizeDecrease")}
                    title={t("settings.fontSizeDecrease")}
                    disabled={!canDecreaseFontSize}
                    onClick={onDecreaseFontSize}
                  >
                    A-
                  </button>
                  <span className="font-size-value" aria-live="polite">
                    {fontSize}px
                  </span>
                  <button
                    type="button"
                    className="font-size-button"
                    aria-label={t("settings.fontSizeIncrease")}
                    title={t("settings.fontSizeIncrease")}
                    disabled={!canIncreaseFontSize}
                    onClick={onIncreaseFontSize}
                  >
                    A+
                  </button>
                  <button
                    type="button"
                    className="font-size-reset"
                    disabled={!canResetFontSize}
                    onClick={onResetFontSize}
                  >
                    {t("settings.fontSizeReset")}
                  </button>
                </div>
              </fieldset>
            )}
            {onCheckForUpdates !== undefined && (
              <div className="settings-field">
                <span className="settings-label">
                  {t("settings.updateSection")}
                </span>
                <button
                  type="button"
                  className="settings-save"
                  disabled={updateCheck.phase === "checking"}
                  onClick={runUpdateCheck}
                >
                  {t("settings.checkForUpdates")}
                </button>
                {updateCheck.phase !== "idle" && (
                  <span className="settings-update-status" aria-live="polite">
                    {updateCheck.phase === "checking" &&
                      t("settings.updateChecking")}
                    {updateCheck.phase === "available" &&
                      t("settings.updateAvailable", {
                        version: updateCheck.version ?? "",
                      })}
                    {updateCheck.phase === "upToDate" &&
                      t("settings.updateUpToDate")}
                    {updateCheck.phase === "error" && t("settings.updateError")}
                  </span>
                )}
              </div>
            )}
            {onSetClipboardEditModal !== undefined && (
              <label className="settings-field settings-toggle">
                <input
                  type="checkbox"
                  checked={clipboardEditModal ?? true}
                  onChange={(e) => onSetClipboardEditModal(e.target.checked)}
                />
                <span className="settings-label">
                  {t("settings.clipboardEditModal")}
                </span>
              </label>
            )}
            {onSetAccountUsage !== undefined && (
              <label className="settings-field settings-toggle">
                <input
                  type="checkbox"
                  checked={accountUsage ?? false}
                  onChange={(e) => onSetAccountUsage(e.target.checked)}
                />
                <span className="settings-label">
                  {t("settings.accountUsage")}
                </span>
              </label>
            )}
            {onSetMemoEnabled !== undefined && (
              <label className="settings-field settings-toggle">
                <input
                  type="checkbox"
                  checked={memoEnabled ?? false}
                  onChange={(e) => onSetMemoEnabled(e.target.checked)}
                />
                <span className="settings-label">
                  {t("settings.memoEnabled")}
                </span>
              </label>
            )}
            {onSaveEditor !== undefined && (
              <div className="settings-field">
                <label className="settings-field">
                  <span className="settings-label">{t("settings.editor")}</span>
                  <input
                    type="text"
                    className="settings-input"
                    value={editorDraft}
                    placeholder="cursor -g"
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    onChange={(e) => setEditorDraft(e.target.value)}
                  />
                </label>
                <span className="settings-hint">
                  {t("settings.editorHint")}
                </span>
                <button
                  type="button"
                  className="settings-save"
                  disabled={editorDraft.trim() === currentEditor}
                  onClick={() => onSaveEditor(editorDraft.trim())}
                >
                  {t("settings.save")}
                </button>
                <UnsavedField
                  id="editor"
                  dirty={editorDraft.trim() !== currentEditor}
                  save={() => onSaveEditor(editorDraft.trim())}
                  discard={() => setEditorDraft(currentEditor)}
                />
              </div>
            )}
            {onSaveFileSizeLimits !== undefined &&
              fileSizeLimits !== undefined && (
                <FileSizeLimitsField
                  value={fileSizeLimits}
                  onSave={onSaveFileSizeLimits}
                />
              )}
            {onSaveLiveTerminalMemoryPercent !== undefined &&
              liveTerminalMemoryPercent !== undefined && (
                <LiveTerminalMemoryField
                  value={liveTerminalMemoryPercent}
                  machineMemoryBytes={machineMemoryBytes}
                  onSave={onSaveLiveTerminalMemoryPercent}
                />
              )}
            {onSaveDashboard !== undefined && dashboard !== undefined && (
              <DashboardSettingsField
                value={dashboard}
                onSave={onSaveDashboard}
              />
            )}
            {onSaveFooterThresholds !== undefined &&
              footerThresholds !== undefined && (
                <FooterThresholdsField
                  value={footerThresholds}
                  onSave={onSaveFooterThresholds}
                />
              )}
            {onSaveStallRules !== undefined && stallRules !== undefined && (
              <StallRulesField value={stallRules} onSave={onSaveStallRules} />
            )}
            {onSetHooksRegistered !== undefined &&
              hooksStatus !== undefined && (
                <div className="settings-field">
                  <label className="settings-field settings-toggle">
                    <input
                      type="checkbox"
                      checked={
                        hooksStatus.hooksRegistered &&
                        hooksStatus.statusLineRegistered
                      }
                      onChange={(e) => onSetHooksRegistered(e.target.checked)}
                    />
                    <span className="settings-label">
                      {t("settings.hooksIntegration")}
                    </span>
                  </label>
                  <span className="settings-hint">
                    {hooksStatus.statusLineConflict
                      ? t("settings.hooksConflictHint")
                      : t("settings.hooksIntegrationHint")}
                  </span>
                </div>
              )}
            {onShowOnboarding !== undefined && (
              <div className="settings-field">
                <span className="settings-label">
                  {t("settings.onboardingSection")}
                </span>
                <button
                  type="button"
                  className="settings-save"
                  onClick={onShowOnboarding}
                >
                  {t("settings.showOnboarding")}
                </button>
              </div>
            )}
          </div>
          <div
            className="modal-body scrollbar-persistent"
            role="tabpanel"
            id="settings-panel-organizations"
            aria-labelledby="settings-tab-organizations"
            hidden={tab !== "organizations"}
          >
            {onAddOrg !== undefined && (
              <div className="settings-field">
                <span className="settings-label">
                  {t("settings.orgSection")}
                </span>
                <button
                  type="button"
                  className="settings-save"
                  onClick={onAddOrg}
                >
                  {t("settings.addOrg")}
                </button>
              </div>
            )}
            {onSaveColor !== undefined &&
              onSaveAlias !== undefined &&
              orgs !== undefined && (
                <div className="settings-field settings-field-column">
                  <span className="settings-label">
                    {t("settings.orgAppearanceLabel")}
                  </span>
                  <OrgAppearanceEditor
                    orgs={orgs}
                    colors={orgColors ?? {}}
                    aliases={orgAliases ?? {}}
                    onSaveColor={onSaveColor}
                    onSaveAlias={onSaveAlias}
                  />
                </div>
              )}
          </div>
          <div
            className="modal-body scrollbar-persistent"
            role="tabpanel"
            id="settings-panel-notifications"
            aria-labelledby="settings-tab-notifications"
            hidden={tab !== "notifications"}
          >
            {onSetNotifications !== undefined &&
              notificationSettings !== undefined && (
                <NotificationSettingsField
                  value={notificationSettings}
                  onChange={onSetNotifications}
                />
              )}
          </div>
          {onSetPhotoReceiver !== undefined &&
            onRenewPhotoToken !== undefined && (
              <div
                className="modal-body scrollbar-persistent"
                role="tabpanel"
                id="settings-panel-phone-photos"
                aria-labelledby="settings-tab-phone-photos"
                hidden={tab !== "phonePhotos"}
              >
                <PhotoReceiverSettingsField
                  receiver={photoReceiver ?? null}
                  onSetEnabled={onSetPhotoReceiver}
                  onRenewToken={onRenewPhotoToken}
                />
              </div>
            )}
          {onRefreshRuntime !== undefined && onUpdateRuntime !== undefined && (
            <div
              className="modal-body scrollbar-persistent"
              role="tabpanel"
              id="settings-panel-claude-code"
              aria-labelledby="settings-tab-claude-code"
              hidden={tab !== "claudeCode"}
            >
              <RuntimeInfoView
                installs={runtimeInstalls ?? []}
                updateStatus={runtimeUpdateStatus ?? null}
                onRefresh={onRefreshRuntime}
                onUpdate={onUpdateRuntime}
              />
            </div>
          )}
          <div
            className="modal-body scrollbar-persistent"
            role="tabpanel"
            id="settings-panel-developer"
            aria-labelledby="settings-tab-developer"
            hidden={tab !== "developer"}
          >
            {onSetRenderer !== undefined && (
              <label className="settings-field">
                <span className="settings-label">{t("settings.renderer")}</span>
                <select
                  className="settings-select"
                  value={renderer ?? DEFAULT_XTERM_RENDERER}
                  onChange={(e) =>
                    onSetRenderer(e.target.value === "dom" ? "dom" : "webgl")
                  }
                >
                  <option value="webgl">{t("settings.rendererWebgl")}</option>
                  <option value="dom">{t("settings.rendererDom")}</option>
                </select>
              </label>
            )}
            {onOpenDevtools !== undefined && (
              <button
                type="button"
                className="settings-save"
                onClick={onOpenDevtools}
              >
                {t("settings.openDevtools")}
              </button>
            )}
            {onOpenDebugPanel !== undefined && (
              <button
                type="button"
                className="settings-save"
                onClick={onOpenDebugPanel}
              >
                {t("settings.openDebugPanel")}
              </button>
            )}
            <RecordInputField />
            {onSaveLogFileMaxMb !== undefined && logFileMaxMb !== undefined && (
              <LogFilesField maxMb={logFileMaxMb} onSave={onSaveLogFileMaxMb} />
            )}
          </div>
        </div>
        <UnsavedChangesBar />
      </UnsavedChangesProvider>
    </Modal>
  );
}
