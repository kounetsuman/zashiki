import {
  type ClaudeInstall,
  type DashboardSettings,
  DEFAULT_PHOTO_FOLDER,
  type FileSizeLimits,
  type FooterThresholds,
  type HooksStatusMessage,
  type LaunchPreset,
  type NotificationSettings,
  type RuntimeUpdateStatusMessage,
  type StallRules,
  type UpdateCheckResultMessage,
} from "@zashiki/shared";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { type Locale, SUPPORTED_LOCALES } from "../i18n/detect.js";
import { DashboardSettingsField } from "./DashboardSettingsField.js";
import { FileSizeLimitsField } from "./FileSizeLimitsField.js";
import { FooterThresholdsField } from "./FooterThresholdsField.js";
import { LaunchPresetsField } from "./LaunchPresetsField.js";
import { LogFileRows, LogFilesField } from "./LogFilesField.js";
import { Modal } from "./Modal.js";
import { NotificationSettingsField } from "./NotificationSettingsField.js";
import { OrgAppearanceEditor } from "./OrgAppearanceEditor.js";
import { RuntimeInfoView } from "./RuntimeInfoView.js";
import { StallRulesField } from "./StallRulesField.js";
import "./SettingsModal.css";
import {
  type ModalTab,
  ModalTabNav,
  ModalTabPanel,
  TABBED_MODAL_CLASS,
  useModalTabs,
} from "./modal-tabs.js";
import { SettingsRow, SettingsSection, Switch } from "./settings-layout.js";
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
  | "claudeCode"
  | "developer";

export interface SettingsModalProps {
  /** Current display language (i18n.language). */
  language: string;
  /** Apply the language and persist it to config.json. */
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
  /** Persist the editor command. A blank value clears it back to the ZK_EDITOR / cursor -g fallback. */
  onSaveEditor?(command: string): void;
  /** The photo shelf's watched folder as configured. Omit (with the handler) to hide the field. */
  photoFolder?: string;
  /** Persist the watched folder. A blank value goes back to ~/Downloads. */
  onSavePhotoFolder?(folder: string): void;
  /** How large a file the Viewer opens. Omit (with the handler) to hide the section. */
  fileSizeLimits?: FileSizeLimits;
  /** Persist the Viewer file-size limits. */
  onSaveFileSizeLimits?(limits: FileSizeLimits): void;
  /** How large one log file grows, in MB. Omit (with the handler) to hide the field. */
  logFileMaxMb?: number;
  /** Persist how large one log file grows. */
  onSaveLogFileMaxMb?(maxMb: number): void;
  /** Whether server.log takes new lines. */
  serverLogEnabled?: boolean;
  /** Whether operations.log takes new lines. */
  operationsLogEnabled?: boolean;
  /** Persist whether server.log takes new lines. */
  onSetServerLogEnabled?(enabled: boolean): void;
  /** Persist whether operations.log takes new lines. */
  onSetOperationsLogEnabled?(enabled: boolean): void;
  /** Current dashboard page settings. Omit (with the handler) to hide the section. */
  dashboard?: DashboardSettings;
  /** Persist the dashboard page settings. A blank address turns the feature off. */
  onSaveDashboard?(dashboard: DashboardSettings): void;
  /** Current status-footer severity thresholds. Omit (with the handler) to hide the section. */
  footerThresholds?: FooterThresholds;
  /** Persist the status-footer severity thresholds. */
  onSaveFooterThresholds?(thresholds: FooterThresholds): void;
  /** When a background task counts as stalled. Omit (with the handler) to hide the section. */
  stallRules?: StallRules;
  /** Persist the stall rules. */
  onSaveStallRules?(rules: StallRules): void;
  /** Current per-category notification switches. Omit (with the handler) to hide the section. */
  notificationSettings?: NotificationSettings;
  /** Persist the per-category notification switches (applied live). */
  onSetNotifications?(settings: NotificationSettings): void;
  /** Current Claude Code integration status (from hooks.status). Omit to hide the toggle. */
  hooksStatus?: Omit<HooksStatusMessage, "t">;
  /** Install (true) or remove (false) the integration (hooks.register / hooks.unregister). */
  onSetHooksRegistered?(register: boolean): void;
  /** The saved launch-option presets. Omit (with the handler) to hide the section. */
  launchPresets?: readonly LaunchPreset[];
  /** Persist the whole list of launch-option presets. */
  onSaveLaunchPresets?(presets: LaunchPreset[]): void;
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
 * Settings modal opened from the footer gear. A right-side menu switches between the General,
 * Organizations, Notifications, Claude Code, and Developer panels; the active-tab background slides to
 * the chosen tab and the panels cross-fade. All panels stay mounted so unsaved drafts survive a switch,
 * and the bar at the bottom saves or discards every draft at once.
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
  photoFolder,
  onSavePhotoFolder,
  fileSizeLimits,
  onSaveFileSizeLimits,
  logFileMaxMb,
  onSaveLogFileMaxMb,
  serverLogEnabled,
  operationsLogEnabled,
  onSetServerLogEnabled,
  onSetOperationsLogEnabled,
  dashboard,
  onSaveDashboard,
  footerThresholds,
  onSaveFooterThresholds,
  stallRules,
  onSaveStallRules,
  notificationSettings,
  onSetNotifications,
  hooksStatus,
  onSetHooksRegistered,
  launchPresets,
  onSaveLaunchPresets,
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

  const currentPhotoFolder = photoFolder ?? DEFAULT_PHOTO_FOLDER;
  const [photoFolderDraft, setPhotoFolderDraft] = useState(currentPhotoFolder);
  useEffect(
    () => setPhotoFolderDraft(currentPhotoFolder),
    [currentPhotoFolder],
  );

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

  const hasRuntime =
    onRefreshRuntime !== undefined && onUpdateRuntime !== undefined;
  const hasIntegration =
    onSetHooksRegistered !== undefined && hooksStatus !== undefined;
  const hasLaunchPresets =
    onSaveLaunchPresets !== undefined && launchPresets !== undefined;
  const hasClaudeCodeTab = hasRuntime || hasIntegration || hasLaunchPresets;
  const tabs: ModalTab<SettingsTab>[] = [
    { id: "general", label: t("settings.tabGeneral") },
    { id: "organizations", label: t("settings.tabOrganizations") },
    { id: "notifications", label: t("settings.tabNotifications") },
    ...(hasClaudeCodeTab
      ? [{ id: "claudeCode" as const, label: t("settings.tabClaudeCode") }]
      : []),
    { id: "developer", label: t("settings.tabDeveloper") },
  ];

  const tabState = useModalTabs<SettingsTab>("general");

  const panel = (id: SettingsTab, content: ReactNode) => (
    <ModalTabPanel
      title={tabs.find((entry) => entry.id === id)?.label ?? ""}
      tab={{ id, state: tabState, idPrefix: "settings" }}
      keepMounted
    >
      {content}
    </ModalTabPanel>
  );

  return (
    <Modal
      title={t("view.settings")}
      closeLabel={t("settings.close")}
      onClose={onClose}
      className={`${TABBED_MODAL_CLASS} settings-modal`}
    >
      <UnsavedChangesProvider>
        <div className="modal-main">
          <ModalTabNav
            tabs={tabs}
            active={tabState.active}
            idPrefix="settings"
            panelsKeptMounted
            onSelect={(id) => tabState.select(id)}
          />
          <div className="modal-tab-panels">
            {panel(
              "general",
              <>
                <SettingsSection
                  heading={t("settings.section.display")}
                  description={t("settings.section.displayDesc")}
                >
                  <SettingsRow nameFor="control" name={t("settings.language")}>
                    {({ controlId }) => (
                      <select
                        id={controlId}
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
                    )}
                  </SettingsRow>
                  <UnsavedField
                    id="language"
                    dirty={draft !== current}
                    save={() => onSaveLanguage(draft)}
                    discard={() => setDraft(current)}
                  />
                  {fontSize !== undefined && (
                    <SettingsRow nameFor="group" name={t("settings.fontSize")}>
                      {({ nameId }) => (
                        <fieldset
                          className="font-size-controls"
                          aria-labelledby={nameId}
                        >
                          <button
                            type="button"
                            className="settings-button font-size-button"
                            aria-label={t("settings.fontSizeDecrease")}
                            title={t("settings.fontSizeDecrease")}
                            disabled={!canDecreaseFontSize}
                            onClick={onDecreaseFontSize}
                          >
                            −
                          </button>
                          <span className="font-size-value" aria-live="polite">
                            {fontSize}px
                          </span>
                          <button
                            type="button"
                            className="settings-button font-size-button"
                            aria-label={t("settings.fontSizeIncrease")}
                            title={t("settings.fontSizeIncrease")}
                            disabled={!canIncreaseFontSize}
                            onClick={onIncreaseFontSize}
                          >
                            +
                          </button>
                          <button
                            type="button"
                            className="settings-button-ghost"
                            disabled={!canResetFontSize}
                            onClick={onResetFontSize}
                          >
                            {t("settings.fontSizeReset")}
                          </button>
                        </fieldset>
                      )}
                    </SettingsRow>
                  )}
                  {onSetMemoEnabled !== undefined && (
                    <SettingsRow
                      nameFor="control"
                      name={t("settings.memoEnabled")}
                      hint={t("settings.memoEnabledHint")}
                    >
                      {({ controlId, hintId }) => (
                        <Switch
                          id={controlId}
                          aria-describedby={hintId}
                          checked={memoEnabled ?? false}
                          onChange={(e) => onSetMemoEnabled(e.target.checked)}
                        />
                      )}
                    </SettingsRow>
                  )}
                  {onSetClipboardEditModal !== undefined && (
                    <SettingsRow
                      nameFor="control"
                      name={t("settings.clipboardEditModal")}
                      hint={t("settings.clipboardEditModalHint")}
                    >
                      {({ controlId, hintId }) => (
                        <Switch
                          id={controlId}
                          aria-describedby={hintId}
                          checked={clipboardEditModal ?? true}
                          onChange={(e) =>
                            onSetClipboardEditModal(e.target.checked)
                          }
                        />
                      )}
                    </SettingsRow>
                  )}
                </SettingsSection>
                {onSaveEditor !== undefined && (
                  <SettingsSection
                    heading={t("settings.section.editor")}
                    description={t("settings.section.editorDesc")}
                  >
                    <SettingsRow
                      nameFor="control"
                      name={t("settings.editor")}
                      hint={t("settings.editorHint")}
                    >
                      {({ controlId, hintId }) => (
                        <input
                          id={controlId}
                          aria-describedby={hintId}
                          type="text"
                          className="settings-input"
                          value={editorDraft}
                          placeholder="cursor -g"
                          spellCheck={false}
                          autoCapitalize="off"
                          autoCorrect="off"
                          onChange={(e) => setEditorDraft(e.target.value)}
                        />
                      )}
                    </SettingsRow>
                    <UnsavedField
                      id="editor"
                      dirty={editorDraft.trim() !== currentEditor}
                      save={() => onSaveEditor(editorDraft.trim())}
                      discard={() => setEditorDraft(currentEditor)}
                    />
                  </SettingsSection>
                )}
                {onSavePhotoFolder !== undefined && (
                  <SettingsSection
                    heading={t("settings.section.photos")}
                    description={t("settings.section.photosDesc")}
                  >
                    <SettingsRow
                      nameFor="control"
                      name={t("settings.photoFolder")}
                      hint={t("settings.photoFolderHint")}
                    >
                      {({ controlId, hintId }) => (
                        <input
                          id={controlId}
                          aria-describedby={hintId}
                          type="text"
                          className="settings-input"
                          value={photoFolderDraft}
                          placeholder={DEFAULT_PHOTO_FOLDER}
                          spellCheck={false}
                          autoCapitalize="off"
                          autoCorrect="off"
                          onChange={(e) => setPhotoFolderDraft(e.target.value)}
                        />
                      )}
                    </SettingsRow>
                    <UnsavedField
                      id="photoFolder"
                      dirty={photoFolderDraft.trim() !== currentPhotoFolder}
                      save={() => onSavePhotoFolder(photoFolderDraft.trim())}
                      discard={() => setPhotoFolderDraft(currentPhotoFolder)}
                    />
                  </SettingsSection>
                )}
                {onSaveFileSizeLimits !== undefined &&
                  fileSizeLimits !== undefined && (
                    <SettingsSection
                      heading={t("settings.section.viewer")}
                      description={t("settings.section.viewerDesc")}
                    >
                      <FileSizeLimitsField
                        value={fileSizeLimits}
                        onSave={onSaveFileSizeLimits}
                      />
                    </SettingsSection>
                  )}
                {(onSetAccountUsage !== undefined ||
                  (onSaveFooterThresholds !== undefined &&
                    footerThresholds !== undefined)) && (
                  <SettingsSection
                    heading={t("settings.section.footer")}
                    description={t("settings.section.footerDesc")}
                  >
                    {onSetAccountUsage !== undefined && (
                      <SettingsRow
                        nameFor="control"
                        name={t("settings.accountUsage")}
                      >
                        {({ controlId }) => (
                          <Switch
                            id={controlId}
                            checked={accountUsage ?? false}
                            onChange={(e) =>
                              onSetAccountUsage(e.target.checked)
                            }
                          />
                        )}
                      </SettingsRow>
                    )}
                    {onSaveFooterThresholds !== undefined &&
                      footerThresholds !== undefined && (
                        <FooterThresholdsField
                          value={footerThresholds}
                          onSave={onSaveFooterThresholds}
                        />
                      )}
                  </SettingsSection>
                )}
                {onSaveStallRules !== undefined && stallRules !== undefined && (
                  <SettingsSection
                    heading={t("settings.section.backgroundTasks")}
                    description={t("settings.section.backgroundTasksDesc")}
                  >
                    <StallRulesField
                      value={stallRules}
                      onSave={onSaveStallRules}
                    />
                  </SettingsSection>
                )}
                {onSaveDashboard !== undefined && dashboard !== undefined && (
                  <SettingsSection
                    heading={t("settings.section.dashboard")}
                    description={t("settings.section.dashboardDesc")}
                  >
                    <DashboardSettingsField
                      value={dashboard}
                      onSave={onSaveDashboard}
                    />
                  </SettingsSection>
                )}
                {(onCheckForUpdates !== undefined ||
                  onShowOnboarding !== undefined) && (
                  <SettingsSection
                    heading={t("settings.section.other")}
                    description={t("settings.section.otherDesc")}
                  >
                    {onCheckForUpdates !== undefined && (
                      <SettingsRow
                        name={t("settings.updateSection")}
                        hint={t("settings.updateHint")}
                      >
                        <div className="settings-update">
                          <button
                            type="button"
                            className="settings-button"
                            disabled={updateCheck.phase === "checking"}
                            onClick={runUpdateCheck}
                          >
                            {t("settings.checkForUpdates")}
                          </button>
                          {updateCheck.phase !== "idle" && (
                            <span
                              className="settings-update-status"
                              aria-live="polite"
                            >
                              {updateCheck.phase === "checking" &&
                                t("settings.updateChecking")}
                              {updateCheck.phase === "available" &&
                                t("settings.updateAvailable", {
                                  version: updateCheck.version ?? "",
                                })}
                              {updateCheck.phase === "upToDate" &&
                                t("settings.updateUpToDate")}
                              {updateCheck.phase === "error" &&
                                t("settings.updateError")}
                            </span>
                          )}
                        </div>
                      </SettingsRow>
                    )}
                    {onShowOnboarding !== undefined && (
                      <SettingsRow name={t("settings.onboardingSection")}>
                        <button
                          type="button"
                          className="settings-button"
                          onClick={onShowOnboarding}
                        >
                          {t("settings.showOnboarding")}
                        </button>
                      </SettingsRow>
                    )}
                  </SettingsSection>
                )}
              </>,
            )}
            {panel(
              "organizations",
              <>
                {onAddOrg !== undefined && (
                  <SettingsSection
                    heading={t("settings.section.orgs")}
                    description={t("settings.section.orgsDesc")}
                  >
                    <SettingsRow
                      name={t("settings.addOrgName")}
                      hint={t("settings.addOrgHint")}
                    >
                      <button
                        type="button"
                        className="settings-button"
                        onClick={onAddOrg}
                      >
                        {t("settings.addOrg")}
                      </button>
                    </SettingsRow>
                  </SettingsSection>
                )}
                {onSaveColor !== undefined &&
                  onSaveAlias !== undefined &&
                  orgs !== undefined && (
                    <SettingsSection
                      heading={t("settings.section.orgAppearance")}
                      description={t("settings.section.orgAppearanceDesc")}
                    >
                      <OrgAppearanceEditor
                        orgs={orgs}
                        colors={orgColors ?? {}}
                        aliases={orgAliases ?? {}}
                        onSaveColor={onSaveColor}
                        onSaveAlias={onSaveAlias}
                      />
                    </SettingsSection>
                  )}
              </>,
            )}
            {panel(
              "notifications",
              onSetNotifications !== undefined &&
                notificationSettings !== undefined && (
                  <NotificationSettingsField
                    value={notificationSettings}
                    onChange={onSetNotifications}
                  />
                ),
            )}
            {hasClaudeCodeTab &&
              panel(
                "claudeCode",
                <>
                  {hasIntegration && (
                    <SettingsSection
                      heading={t("settings.section.integration")}
                    >
                      <SettingsRow
                        nameFor="control"
                        name={t("settings.hooksIntegration")}
                        hint={
                          hooksStatus.statusLineConflict
                            ? t("settings.hooksConflictHint")
                            : t("settings.hooksIntegrationHint")
                        }
                      >
                        {({ controlId, hintId }) => (
                          <Switch
                            id={controlId}
                            aria-describedby={hintId}
                            checked={
                              hooksStatus.hooksRegistered &&
                              hooksStatus.statusLineRegistered
                            }
                            onChange={(e) =>
                              onSetHooksRegistered(e.target.checked)
                            }
                          />
                        )}
                      </SettingsRow>
                    </SettingsSection>
                  )}
                  {hasLaunchPresets && (
                    <SettingsSection
                      heading={t("settings.section.launchPresets")}
                      description={t("settings.section.launchPresetsDesc")}
                    >
                      <LaunchPresetsField
                        value={launchPresets}
                        onSave={onSaveLaunchPresets}
                      />
                    </SettingsSection>
                  )}
                  {hasRuntime && (
                    <SettingsSection
                      heading={t("settings.section.cli")}
                      description={t("settings.section.cliDesc")}
                    >
                      <RuntimeInfoView
                        installs={runtimeInstalls ?? []}
                        updateStatus={runtimeUpdateStatus ?? null}
                        onRefresh={onRefreshRuntime}
                        onUpdate={onUpdateRuntime}
                      />
                    </SettingsSection>
                  )}
                </>,
              )}
            {panel(
              "developer",
              <>
                {onSetRenderer !== undefined && (
                  <SettingsSection heading={t("settings.section.terminal")}>
                    <SettingsRow
                      nameFor="control"
                      name={t("settings.renderer")}
                      hint={t("settings.rendererHint")}
                    >
                      {({ controlId, hintId }) => (
                        <select
                          id={controlId}
                          aria-describedby={hintId}
                          className="settings-select"
                          value={renderer ?? DEFAULT_XTERM_RENDERER}
                          onChange={(e) =>
                            onSetRenderer(
                              e.target.value === "dom" ? "dom" : "webgl",
                            )
                          }
                        >
                          <option value="webgl">
                            {t("settings.rendererWebgl")}
                          </option>
                          <option value="dom">
                            {t("settings.rendererDom")}
                          </option>
                        </select>
                      )}
                    </SettingsRow>
                  </SettingsSection>
                )}
                {(onOpenDevtools !== undefined ||
                  onOpenDebugPanel !== undefined) && (
                  <SettingsSection heading={t("settings.section.inspect")}>
                    {onOpenDevtools !== undefined && (
                      <SettingsRow name={t("settings.devtools")}>
                        <button
                          type="button"
                          className="settings-button"
                          aria-label={t("settings.openDevtools")}
                          onClick={onOpenDevtools}
                        >
                          {t("settings.open")}
                        </button>
                      </SettingsRow>
                    )}
                    {onOpenDebugPanel !== undefined && (
                      <SettingsRow name={t("settings.debugPanel")}>
                        <button
                          type="button"
                          className="settings-button"
                          aria-label={t("settings.openDebugPanel")}
                          onClick={onOpenDebugPanel}
                        >
                          {t("settings.open")}
                        </button>
                      </SettingsRow>
                    )}
                  </SettingsSection>
                )}
                <SettingsSection heading={t("settings.section.logs")}>
                  <LogFileRows
                    serverLogEnabled={serverLogEnabled}
                    operationsLogEnabled={operationsLogEnabled}
                    onSetServerLogEnabled={onSetServerLogEnabled}
                    onSetOperationsLogEnabled={onSetOperationsLogEnabled}
                  />
                  {onSaveLogFileMaxMb !== undefined &&
                    logFileMaxMb !== undefined && (
                      <LogFilesField
                        maxMb={logFileMaxMb}
                        onSave={onSaveLogFileMaxMb}
                      />
                    )}
                </SettingsSection>
              </>,
            )}
          </div>
        </div>
        <UnsavedChangesBar />
      </UnsavedChangesProvider>
    </Modal>
  );
}
