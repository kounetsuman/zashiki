import {
  type ClaudeInstall,
  type ClientMessage,
  claudeSessionId,
  type DashboardSettings,
  DEFAULT_FILE_SIZE_LIMITS,
  DEFAULT_FOOTER_THRESHOLDS,
  DEFAULT_LOG_FILE_MAX_MB,
  DEFAULT_NOTIFICATION_SETTINGS,
  type FileSizeLimits,
  type FooterThresholds,
  type HooksStatusMessage,
  isClaudeRunning,
  isSinglePathSegment,
  type LaunchPreset,
  type NotificationSettings,
  type PastedText,
  partitionNotifications,
  type RuntimeUpdateStatusMessage,
  resolveOrgColor,
  type ServerMessage,
  type SessionCommit,
  type SessionImage,
  type SessionSearchHit,
  type TerminalSize,
  type TextEncoding,
  type UpdateCheckResultMessage,
  unreadCount,
  updateAvailableVersion,
} from "@zashiki/shared";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import type { ClipboardApi } from "./api/clipboard.js";
import type { CockpitTerminalsApi } from "./api/cockpit-terminals.js";
import type { CrashApi } from "./api/crash.js";
import type { DashboardApi } from "./api/dashboard.js";
import type { FilesApi } from "./api/files.js";
import type { FilesListApi } from "./api/files-list.js";
import type { FsApi } from "./api/fs.js";
import type { GitApi } from "./api/git.js";
import type { PhotosApi } from "./api/photos.js";
import type { ReposApi } from "./api/repos.js";
import { DebugView } from "./debug/DebugView.js";
import {
  type ControlDebugSnapshot,
  footerAbnormalNotice,
  type TermDebugSnapshot,
} from "./debug/debug-model.js";
import { diffSide } from "./diff/diff-model.js";
import type { Locale } from "./i18n/detect.js";
import i18n from "./i18n/index.js";
import { nameActivitySessions } from "./lib/activity-sessions.js";
import { clientLog } from "./lib/client-log.js";
import { copyTextLater } from "./lib/clipboard-later.js";
import {
  commitTitle,
  effectiveCustomTitle,
  loadConversationTitles,
  nextDuplicateTitle,
  resolveTitle,
  saveConversationTitles,
} from "./lib/conversation-title.js";
import { draggedPathsReader } from "./lib/dragged-paths.js";
import {
  loadFirstRunWizardSeen,
  saveFirstRunWizardSeen,
  shouldShowFirstRunWizard,
} from "./lib/first-run-wizard.js";
import {
  loadFooterBeforeCompactionOpen,
  saveFooterBeforeCompactionOpen,
} from "./lib/footer-before-compaction.js";
import { idleCockpitTerminalRows } from "./lib/idle-cockpit-terminals.js";
import { createNotifier, type Notifier } from "./lib/notify.js";
import { loadOnboardingSeen, saveOnboardingSeen } from "./lib/onboarding.js";
import {
  openPickedFiles,
  type PickedFile,
  pickAndReadFiles,
} from "./lib/open-file-dialog.js";
import type { PopOutApi, ScreenPoint } from "./lib/pop-out.js";
import { createSerialQueue } from "./lib/serial-queue.js";
import { canOpenDevtools, openDevtools } from "./lib/tauri-devtools.js";
import { TerminalStartLog } from "./lib/terminal-start-log.js";
import { memoDirty } from "./memo/memo-model.js";
import { memoSaveFailureNotice } from "./memo/memo-save-failure.js";
import { createMemoSaver } from "./memo/memo-saver.js";
import type { MemoViewState } from "./memo/memo-view-state.js";
import {
  backgroundTaskRows,
  backgroundTasksBadge,
  stalledCockpitTerminalIds,
} from "./session/background-task-rows.js";
import {
  commitPatchFileName,
  hasUnpushedCommit,
} from "./session/session-commits.js";
import { sessionImageFile } from "./session/session-images.js";
import { sessionInfoPaneLines } from "./session/session-info-pane.js";
import { distinctLinkCount } from "./session/session-links.js";
import { pastedTextFileName } from "./session/session-pasted-texts.js";
import {
  clampFiveHourWhenLimited,
  fmtResetClock,
  usageRemainingPercent,
} from "./session/status-footer.js";
import type { TermAttachStatus } from "./session/terminal-session.js";
import {
  createAppStore,
  newestAddedCockpitTerminalId,
} from "./state/app-store.js";
import type { SessionToast } from "./state/session-toast-model.js";
import { isPinned, tabKey } from "./tabs/tab-model.js";
import { AccountIndicator } from "./ui/AccountIndicator.js";
import { AccountUsageFooter } from "./ui/AccountUsageFooter.js";
import { AccountUsageModal } from "./ui/AccountUsageModal.js";
import { AddOrgModal } from "./ui/AddOrgModal.js";
import { BackgroundTaskView } from "./ui/BackgroundTaskView.js";
import { CockpitTerminalListView } from "./ui/CockpitTerminalListView.js";
import { CrashReportModal } from "./ui/CrashReportModal.js";
import { DashboardOverlay } from "./ui/DashboardOverlay.js";
import { DiffView } from "./ui/DiffView.js";
import { ErrorBoundary } from "./ui/ErrorBoundary.js";
import { ErrorDialog } from "./ui/ErrorDialog.js";
import { FirstRunSetupWizard } from "./ui/FirstRunSetupWizard.js";
import {
  commitPatchFailureNotice,
  droppedFilesFailureNotice,
  droppedItemsSkippedNotice,
  type FailureNotice,
  type FsOperation,
  fsFailureNotice,
  InvalidFileNameError,
  openedFilesListenFailureNotice,
  openFilesFailureNotice,
  openInEditorFailureNotice,
  pastedTextCopyFailureNotice,
  pastedTextFailureNotice,
  sessionImageFailureNotice,
  unreadableFileNotice,
  updateFailureNotice,
} from "./ui/failure-notices.js";
import { HelpModal } from "./ui/HelpModal.js";
import { LimitIndicator } from "./ui/LimitIndicator.js";
import { EmptyMainArea, NoTabOpen } from "./ui/MainAreaEmptyState.js";
import { MemoEditor } from "./ui/MemoEditor.js";
import { MOTION_STYLE, motionAttr } from "./ui/motion.js";
import { NavigationBar } from "./ui/NavigationBar.js";
import { NotificationView } from "./ui/NotificationView.js";
import { PhotoShelf } from "./ui/PhotoShelf.js";
import { PoppedOutNotice } from "./ui/PoppedOutNotice.js";
import { QuickOpen } from "./ui/QuickOpen.js";
import { QuitSaveOverlay } from "./ui/QuitSaveOverlay.js";
import {
  SessionInfoModal,
  type TimelineRowRequest,
} from "./ui/SessionInfoModal.js";
import { SessionInfoPane } from "./ui/SessionInfoPane.js";
import { SessionInfoToolbar } from "./ui/SessionInfoToolbar.js";
import { SessionSearch } from "./ui/SessionSearch.js";
import { SessionStatusFooter } from "./ui/SessionStatusFooter.js";
import { SessionToaster } from "./ui/SessionToaster.js";
import { SettingsModal } from "./ui/SettingsModal.js";
import { StartupCard } from "./ui/StartupProgress.js";
import { TabBar } from "./ui/TabBar.js";
import { TerminalView, type TerminalViewSession } from "./ui/TerminalView.js";
import { Toaster } from "./ui/Toaster.js";
import { UpdateBanner } from "./ui/UpdateBanner.js";
import { UpdateOverlay } from "./ui/UpdateOverlay.js";
import { UsageLimitWarningDialog } from "./ui/UsageLimitWarningDialog.js";
import { useActivityAutoRead } from "./ui/useActivityAutoRead.js";
import { useAppKeyboardShortcuts } from "./ui/useAppKeyboardShortcuts.js";
import { useAppTabs } from "./ui/useAppTabs.js";
import { useBackgroundTasks } from "./ui/useBackgroundTasks.js";
import { useBeforeUnloadGuard } from "./ui/useBeforeUnloadGuard.js";
import { useBrowserLinks } from "./ui/useBrowserLinks.js";
import { useClipboardCopy } from "./ui/useClipboardCopy.js";
import { useClipboardEditEnabled } from "./ui/useClipboardEditEnabled.js";
import { useCopyToast } from "./ui/useCopyToast.js";
import { useCrashReport } from "./ui/useCrashReport.js";
import { useDashboard } from "./ui/useDashboard.js";
import { useDiff } from "./ui/useDiff.js";
import { useEditMenuHistory } from "./ui/useEditMenuHistory.js";
import { type FileDropError, useFileDrop } from "./ui/useFileDrop.js";
import { useIdleCockpitTerminals } from "./ui/useIdleCockpitTerminals.js";
import { useLocalNotices } from "./ui/useLocalNotices.js";
import { useOpenedFiles } from "./ui/useOpenedFiles.js";
import { usePastedTexts } from "./ui/usePastedTexts.js";
import { usePhotoShelf } from "./ui/usePhotoShelf.js";
import { usePoppedOut } from "./ui/usePoppedOut.js";
import { useQuitGuard } from "./ui/useQuitGuard.js";
import { useSeenNotifications } from "./ui/useSeenNotifications.js";
import { useSelfUpdate } from "./ui/useSelfUpdate.js";
import { useSessionCommits } from "./ui/useSessionCommits.js";
import { useSessionImages } from "./ui/useSessionImages.js";
import {
  availableSessionInfoTabs,
  useSessionInfoTab,
} from "./ui/useSessionInfoTab.js";
import { useSessionLinks } from "./ui/useSessionLinks.js";
import { useSessionStats } from "./ui/useSessionStats.js";
import { useStallRules } from "./ui/useStallRules.js";
import { useTerminalFileDrop } from "./ui/useTerminalFileDrop.js";
import { useTerminalFontSize } from "./ui/useTerminalFontSize.js";
import { useUsageLimitWarning } from "./ui/useUsageLimitWarning.js";
import { useViewer } from "./ui/useViewer.js";
import {
  useLeftAreaPresence,
  useViewSelection,
} from "./ui/useViewSelection.js";
import { useXtermRenderer } from "./ui/useXtermRenderer.js";
import { Viewer } from "./ui/Viewer.js";
import { WelcomeOnboardingModal } from "./ui/WelcomeOnboardingModal.js";
import { type MediaKind, mediaKind } from "./viewer/media.js";
import {
  encodingOf,
  type RenamedViewer,
  viewersAffectedByRename,
} from "./viewer/viewer-model.js";
import type { ControlStatus } from "./ws/control.js";

type ViewStorage = Pick<Storage, "getItem" | "setItem">;

function defaultViewStorage(): ViewStorage | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

/** Derives repoPath by subtracting the repo-relative relPath from a Quick Open file's absolute path. */
function repoPathOfListedFile(file: { path: string; relPath: string }): string {
  return file.path
    .slice(0, file.path.length - file.relPath.length)
    .replace(/\/+$/, "");
}

export interface AppControl {
  getStatus(): ControlStatus;
  send(msg: ClientMessage): boolean;
  onMessage(fn: (m: ServerMessage) => void): () => void;
  onStatus(fn: (s: ControlStatus) => void): () => void;
  /** Diagnostic display for debug mode. */
  debugSnapshot(): ControlDebugSnapshot;
  onProtocol(fn: (dir: "send" | "recv", t: string) => void): () => void;
}

export interface AppSession extends TerminalViewSession {
  getStatus(): TermAttachStatus;
  onStatus(fn: (s: TermAttachStatus) => void): () => void;
  /** Diagnostic display for debug mode. */
  debugSnapshot(): TermDebugSnapshot;
  select(cockpitTerminalId: string): void;
  /** Id of the currently attached term (null if not open; used to match unknown_term). */
  getTermId(): string | null;
  /** The last size this window's terminal view measured, kept while no term is open (null if none yet). */
  getViewSize(): TerminalSize | null;
  /** Re-attaches the pty on term.reconnect (e.g. after a restore). */
  reconnect(): void;
  /** Re-attaches with backoff when the server reports the term as unknown. */
  retryLostTerm(): void;
  /** Releases the terminal while there are 0 cockpit terminals to stop respawn. */
  suspend(): void;
  /** Re-attaches the terminal when cockpit terminals revive. */
  resume(): void;
  /** The Cockpit Terminals shown in their own window, which the main terminal must not attach to. */
  setPoppedOut?(ids: ReadonlySet<string>): void;
}

export interface AppProps {
  control: AppControl;
  session: AppSession;
  gitApi: GitApi;
  fsApi: FsApi;
  /** The viewer's file read REST (read-only). */
  filesApi: FilesApi;
  /** The quick-open (Cmd+P) file-listing REST. */
  filesListApi: FilesListApi;
  /** The "add org" REST (registers a directory into repos.conf). */
  reposApi: ReposApi;
  /** Surfaces the previous run's crash log on launch (omitted in tests that don't exercise it). */
  crashApi?: CrashApi;
  /** Reads a local dashboard file for the launch/wake overlay (omitted in tests that don't exercise it). */
  dashboardApi?: DashboardApi;
  /** Reads the clipboard image a Ctrl+V or Cmd+V pastes, for its preview (omitted in tests that don't exercise it). */
  clipboardApi?: ClipboardApi;
  /** Reads terminal activity and screens for the idle terminals (omitted in tests that don't exercise it). */
  cockpitTerminalsApi?: CockpitTerminalsApi;
  /** Thumbnails and paste paths for the photo shelf (omitted: the shelf never shows). */
  photosApi?: PhotosApi;
  /** Notification service (defaults to the real Web Notification + synthesized sound). */
  notifier?: Notifier;
  /** Persistence target for view selection state (defaults to localStorage). */
  viewStorage?: ViewStorage | null;
  /** The desktop shell's pop-out windows (omitted outside the desktop app, which hides the feature). */
  popOut?: PopOutApi;
}

export function App({
  control,
  session,
  gitApi,
  fsApi,
  filesApi,
  filesListApi,
  reposApi,
  crashApi,
  dashboardApi,
  clipboardApi,
  cockpitTerminalsApi,
  photosApi,
  notifier: notifierProp,
  viewStorage: viewStorageProp,
  popOut,
}: AppProps) {
  const { t } = useTranslation();
  const terminalFont = useTerminalFontSize();
  const terminalRenderer = useXtermRenderer();
  const clipboardEdit = useClipboardEditEnabled();
  const [addOrgOpen, setAddOrgOpen] = useState(false);
  const [slowLoadCockpitTerminalId, setSlowLoadCockpitTerminalId] = useState<
    string | null
  >(null);
  const [accountUsage, setAccountUsage] = useState(false);
  const [memoEnabled, setMemoEnabled] = useState(false);
  const [editor, setEditor] = useState<string | null>(null);
  const [photoFolder, setPhotoFolder] = useState<string | undefined>(undefined);
  const [launchPresets, setLaunchPresets] = useState<LaunchPreset[]>([]);
  const [footerThresholds, setFooterThresholds] = useState<FooterThresholds>(
    DEFAULT_FOOTER_THRESHOLDS,
  );
  const [notificationSettings, setNotificationSettings] =
    useState<NotificationSettings>(DEFAULT_NOTIFICATION_SETTINGS);
  // null until the server's config.sync arrives, which is also what marks the launch moment.
  const [dashboardSettings, setDashboardSettings] =
    useState<DashboardSettings | null>(null);
  const [fileSizeLimits, setFileSizeLimits] = useState<FileSizeLimits>(
    DEFAULT_FILE_SIZE_LIMITS,
  );
  const [logFileMaxMb, setLogFileMaxMb] = useState<number>(
    DEFAULT_LOG_FILE_MAX_MB,
  );
  const [serverLogEnabled, setServerLogEnabled] = useState(true);
  const [operationsLogEnabled, setOperationsLogEnabled] = useState(true);
  const [accountUsageModalOpen, setAccountUsageModalOpen] = useState(false);
  const [hooksStatus, setHooksStatus] = useState<HooksStatusMessage | null>(
    null,
  );
  const [runtimeInstalls, setRuntimeInstalls] = useState<ClaudeInstall[]>([]);
  const [runtimeUpdateStatus, setRuntimeUpdateStatus] = useState<Omit<
    RuntimeUpdateStatusMessage,
    "t"
  > | null>(null);
  const { crashLog, crashChecked, dismissCrash } = useCrashReport(crashApi);
  const [notifier] = useState(() => notifierProp ?? createNotifier());
  const [viewStorage] = useState(() =>
    viewStorageProp === undefined ? defaultViewStorage() : viewStorageProp,
  );
  const [conversationTitles, setConversationTitles] = useState(() =>
    loadConversationTitles(viewStorage),
  );
  const [wizardSeen, setWizardSeen] = useState(() =>
    loadFirstRunWizardSeen(viewStorage),
  );
  const [beforeCompactionOpen, setBeforeCompactionOpen] = useState(() =>
    loadFooterBeforeCompactionOpen(viewStorage),
  );
  // Gate the first-run flow on persistable storage: a returning/updated user (seen flag present) or
  // a storage-less session starts at "done", so the welcome only ever greets a fresh install.
  const [onboardingStep, setOnboardingStep] = useState<
    "welcome" | "integration" | "done"
  >(() =>
    viewStorage !== null && !loadOnboardingSeen(viewStorage)
      ? "welcome"
      : "done",
  );
  const [debugPanelOpen, setDebugPanelOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  // Help and Settings are peer chrome modals; opening one closes the other so they never stack.
  const toggleSettings = useCallback(() => {
    setHelpModalOpen(false);
    setSettingsModalOpen((v) => !v);
  }, []);
  const toggleHelp = useCallback(() => {
    setSettingsModalOpen(false);
    setHelpModalOpen((v) => !v);
  }, []);

  const { selectedView, handleSelectView, toggleLeftArea } =
    useViewSelection(viewStorage);
  const leftArea = useLeftAreaPresence(selectedView);

  // Interpreting control messages and their side effects (notifications, pty reconnect)
  // is separated into a store outside React; App only subscribes (useSyncExternalStore)
  // and computes derived values.
  const [store] = useState(() =>
    createAppStore({ control, session, notifier }),
  );

  const {
    frame: dashboardFrame,
    showNonce: dashboardShowNonce,
    dismiss: dismissDashboard,
  } = useDashboard(
    dashboardSettings,
    dashboardApi,
    viewStorage,
    // The crash report is the more urgent unsolicited overlay, and two of them must not stack.
    // Waiting for the check to answer keeps the dashboard from winning the race and drawing over it.
    !crashChecked || crashLog !== null,
  );
  const {
    cockpitTerminals,
    orgs,
    orgColors,
    orgAliases,
    accountLimits: rawAccountLimits,
    memo,
    notifications,
    notificationsSynced,
    sessionToasts,
    account,
    accountRefreshing,
    lastError,
    selectedCockpitTerminalId,
    focusNonce,
    resizeNonce,
  } = useSyncExternalStore(store.subscribe, store.getSnapshot);

  const backgroundTasks = useBackgroundTasks(cockpitTerminalsApi);
  const [stallRules, saveStallRules] = useStallRules();
  const backgroundRows = useMemo(
    () =>
      backgroundTaskRows(
        backgroundTasks.tasks,
        backgroundTasks.fetchedAt,
        stallRules,
      ),
    [backgroundTasks, stallRules],
  );
  const stalledShellIds = useMemo(
    () => stalledCockpitTerminalIds(backgroundRows),
    [backgroundRows],
  );

  const idleCockpitTerminals = useIdleCockpitTerminals(
    cockpitTerminalsApi,
    cockpitTerminals,
  );
  const idleRows = useMemo(
    () =>
      idleCockpitTerminalRows(
        idleCockpitTerminals,
        cockpitTerminals,
        (terminal) =>
          resolveTitle(
            effectiveCustomTitle(conversationTitles, terminal),
            terminal,
          ),
      ),
    [idleCockpitTerminals, cockpitTerminals, conversationTitles],
  );

  const { seenIds, markRead } = useSeenNotifications(
    notifications,
    notificationsSynced,
    viewStorage,
  );
  const { activity: activityNotifications, system: systemNotifications } =
    partitionNotifications(notifications);
  const activityUnread = unreadCount(activityNotifications, seenIds);
  const systemUnread = unreadCount(systemNotifications, seenIds);
  const { readToastEntry } = useActivityAutoRead({
    notifications,
    seenIds,
    selectedCockpitTerminalId,
    markRead,
  });
  const activateSessionToast = (toast: SessionToast): void => {
    readToastEntry(toast);
    store.activateSessionToast(toast.cockpitTerminalId);
  };
  const updateVersion = updateAvailableVersion(notifications);
  // Number of cockpit terminals that have hit the usage limit (input for the footer warning).
  const limitedCount = cockpitTerminals.filter(
    (s) => s.limited === true,
  ).length;
  // Account-wide Claude Code usage (null until a session reports limits), corrected by the
  // on-screen limit signal so the footer and the warning dialog read the same number.
  const accountLimits = clampFiveHourWhenLimited(
    rawAccountLimits,
    limitedCount > 0,
  );
  const usageWarning = useUsageLimitWarning({
    limit: accountLimits?.fiveHour,
    band: footerThresholds.usagePercent.crit,
    notifier,
    buildNotification: (limit) => ({
      title: t("usageWarning.title"),
      body: t("usageWarning.notify", {
        percent: usageRemainingPercent(limit.usedPercent),
        time: fmtResetClock(limit.resetsAt ?? Date.now(), { now: Date.now() }),
      }),
    }),
  });
  const usageWarningShown =
    usageWarning.open && accountLimits?.fiveHour?.resetsAt !== undefined;

  const controlStatus = useSyncExternalStore(
    useCallback((cb: () => void) => control.onStatus(() => cb()), [control]),
    () => control.getStatus(),
  );
  const termStatus = useSyncExternalStore(
    useCallback((cb: () => void) => session.onStatus(() => cb()), [session]),
    () => session.getStatus(),
  );

  const {
    tabsState,
    activeSess,
    activeViewerKey,
    activeDiffKey,
    activeMemoKey,
    activateTabByKey,
    closeTab,
    reorderTabByKey,
    pinTabByKey,
    unpinTabByKey,
    openViewerTab,
    openDiffTab,
  } = useAppTabs(
    store,
    cockpitTerminals,
    selectedCockpitTerminalId,
    memoEnabled,
    viewStorage,
  );

  const cockpitTerminalsRef = useRef(cockpitTerminals);
  cockpitTerminalsRef.current = cockpitTerminals;
  const [startLog] = useState(
    () => new TerminalStartLog((entry) => clientLog.report(entry)),
  );
  useEffect(() => () => startLog.dispose(), [startLog]);
  useEffect(() => {
    startLog.seen(cockpitTerminals);
  }, [startLog, cockpitTerminals]);
  const poppedOut = usePoppedOut(popOut, (cockpitTerminalId) => {
    // A window closed because its terminal ended has nothing to come back to.
    if (
      !cockpitTerminalsRef.current.some(
        (s) => s.cockpitTerminalId === cockpitTerminalId,
      )
    )
      return;
    store.selectCockpitTerminal(cockpitTerminalId);
    store.focusTerminal();
  });
  useEffect(() => {
    if (poppedOut.listed) session.setPoppedOut?.(poppedOut.ids);
  }, [session, poppedOut.listed, poppedOut.ids]);
  const shownTerminal =
    selectedCockpitTerminalId === null
      ? undefined
      : cockpitTerminals.find(
          (c) => c.cockpitTerminalId === selectedCockpitTerminalId,
        );
  const popOutTerminal = useCallback(
    (cockpitTerminalId: string, at: ScreenPoint | null): void => {
      const terminal = cockpitTerminals.find(
        (s) => s.cockpitTerminalId === cockpitTerminalId,
      );
      if (terminal === undefined) return;
      const title = resolveTitle(
        effectiveCustomTitle(conversationTitles, terminal),
        terminal,
      );
      poppedOut.popOut(cockpitTerminalId, title, at);
    },
    [cockpitTerminals, conversationTitles, poppedOut.popOut],
  );
  // The list's open gesture on a popped-out terminal goes to its window, not to the main terminal.
  const focusSelectedTerminal = useCallback((): void => {
    const selected = store.getSnapshot().selectedCockpitTerminalId;
    if (selected !== null && poppedOut.ids.has(selected)) {
      poppedOut.show(selected);
    } else {
      store.focusTerminal();
    }
  }, [store, poppedOut.ids, poppedOut.show]);
  const openCockpitTerminal = useCallback(
    (cockpitTerminalId: string): void => {
      if (
        !cockpitTerminalsRef.current.some(
          (s) => s.cockpitTerminalId === cockpitTerminalId,
        )
      )
        return;
      store.selectCockpitTerminal(cockpitTerminalId);
      focusSelectedTerminal();
    },
    [store, focusSelectedTerminal],
  );

  // Footer inputs for the active session tab (undefined for viewer/empty; usage null before a transcript).
  const activeSession =
    activeSess !== null
      ? cockpitTerminals.find((s) => s.cockpitTerminalId === activeSess)
      : undefined;
  const activeSessionUsage = activeSession?.usage ?? null;
  const activeSessionModel = activeSession?.model;
  const sessionInfo = useSessionInfoTab(
    activeSession?.cockpitTerminalId ?? null,
  );
  const activeSessionLinks = useSessionLinks(
    cockpitTerminalsApi,
    activeSess,
    sessionInfo.tab === "links",
  );
  const activeSessionImages = useSessionImages(cockpitTerminalsApi, activeSess);
  const activeSessionPastedTexts = usePastedTexts(
    cockpitTerminalsApi,
    activeSess,
  );
  const activeSessionCommits = useSessionCommits(
    cockpitTerminalsApi,
    activeSess,
    sessionInfo.tab === "commits",
  );
  const shownTerminalAttached = useCallback(
    (): boolean => session.getStatus() === "attached",
    [session],
  );
  const writeToShownTerminal = useCallback(
    (data: string): boolean => {
      if (session.getStatus() !== "attached") return false;
      session.input(data);
      return true;
    },
    [session],
  );
  const pasteTarget =
    activeSess !== null && !poppedOut.ids.has(activeSess) ? activeSess : null;
  const photoShelf = usePhotoShelf({
    control,
    api: photosApi,
    storage: viewStorage,
    target: pasteTarget,
    write: writeToShownTerminal,
    onPasted: focusSelectedTerminal,
  });
  const activeSessionImageUrl = useMemo(
    () =>
      cockpitTerminalsApi === undefined || activeSess === null
        ? undefined
        : (key: string) => cockpitTerminalsApi.imageUrl(activeSess, key),
    [cockpitTerminalsApi, activeSess],
  );
  const activeSessionStats = useSessionStats(
    cockpitTerminalsApi,
    sessionInfo.tab === "stats" || sessionInfo.tab === "timeline"
      ? activeSess
      : null,
  );
  const loadSubagentSteps = useMemo(
    () =>
      cockpitTerminalsApi === undefined || activeSess === null
        ? undefined
        : (agentId: string, signal: AbortSignal) =>
            cockpitTerminalsApi.subagentStats(activeSess, agentId, signal),
    [cockpitTerminalsApi, activeSess],
  );
  const { hide: hideSessionInfo, show: showSessionInfo } = sessionInfo;
  const [timelineRowRequest, setTimelineRowRequest] = useState<
    (TimelineRowRequest & { cockpitTerminalId: string }) | null
  >(null);
  const closeSessionInfo = useCallback(() => {
    hideSessionInfo();
    setTimelineRowRequest(null);
    store.focusTerminal();
  }, [hideSessionInfo, store]);
  const wentToTimelineRow = useCallback(() => setTimelineRowRequest(null), []);
  const sessionInfoTab = sessionInfo.tab;
  const openedTimelineRowRequest = useRef<typeof timelineRowRequest>(null);
  useEffect(() => {
    if (timelineRowRequest === null) return;
    const onItsTerminal = activeSess === timelineRowRequest.cockpitTerminalId;
    if (openedTimelineRowRequest.current !== timelineRowRequest) {
      if (!onItsTerminal) return;
      openedTimelineRowRequest.current = timelineRowRequest;
      showSessionInfo("timeline");
    } else if (!onItsTerminal || sessionInfoTab !== "timeline") {
      setTimelineRowRequest(null);
    }
  }, [activeSess, timelineRowRequest, sessionInfoTab, showSessionInfo]);
  const [sessionSearchOpen, setSessionSearchOpen] = useState(false);
  const openSessionSearch = useCallback(() => setSessionSearchOpen(true), []);
  const closeSessionSearch = useCallback(() => setSessionSearchOpen(false), []);
  const titleOfCockpitTerminal = useCallback(
    (cockpitTerminalId: string): string | undefined => {
      const terminal = cockpitTerminals.find(
        (s) => s.cockpitTerminalId === cockpitTerminalId,
      );
      return terminal === undefined
        ? undefined
        : resolveTitle(
            effectiveCustomTitle(conversationTitles, terminal),
            terminal,
          );
    },
    [cockpitTerminals, conversationTitles],
  );
  const openSearchHit = useCallback(
    (
      cockpitTerminalId: string,
      { position, event }: SessionSearchHit,
    ): void => {
      setSessionSearchOpen(false);
      if (
        !cockpitTerminalsRef.current.some(
          (s) => s.cockpitTerminalId === cockpitTerminalId,
        )
      )
        return;
      setTimelineRowRequest({
        cockpitTerminalId,
        position,
        at: event.at,
        kind: event.kind,
      });
      store.selectCockpitTerminal(cockpitTerminalId);
    },
    [store],
  );
  const activeSessionPaneLines = useMemo(
    () =>
      sessionInfoPaneLines(
        backgroundRows,
        activeSess,
        backgroundTasks.fetchedAt,
        {
          subagentProgress: activeSession?.subagentProgress,
          pendingPrompt: activeSession?.pendingPrompt,
        },
      ),
    [
      backgroundRows,
      activeSess,
      backgroundTasks.fetchedAt,
      activeSession?.subagentProgress,
      activeSession?.pendingPrompt,
    ],
  );
  const sessionInfoTabs = useMemo(
    () => availableSessionInfoTabs(cockpitTerminalsApi !== undefined),
    [cockpitTerminalsApi],
  );
  const sessionInfoCounts = {
    links: distinctLinkCount(activeSessionLinks),
    images: activeSessionImages.length,
    pastedTexts: activeSessionPastedTexts.length,
    commits: activeSessionCommits.commits.length,
  };
  const activeSessionAccent =
    activeSession !== undefined
      ? resolveOrgColor(activeSession.org, orgColors)
      : undefined;

  const {
    buffers: viewerBuffers,
    ensureBuffer,
    ensureMediaBuffer,
    openExternal: openExternalViewer,
    openExternalMedia,
    closeBuffer: closeViewerBuffer,
    togglePreview: toggleViewerPreview,
    setEncoding: setViewerEncoding,
    openAnyway: openViewerAnyway,
    showText: showViewerText,
    pathOf: viewerPathOf,
  } = useViewer(filesApi, activeViewerKey, fileSizeLimits);
  const activeBuffer =
    activeViewerKey !== null ? (viewerBuffers[activeViewerKey] ?? null) : null;

  const {
    buffers: diffBuffers,
    ensureDiff,
    closeDiff,
    toggleLayout: toggleDiffLayout,
  } = useDiff(gitApi, activeDiffKey);
  const activeDiffBuffer =
    activeDiffKey !== null ? (diffBuffers[activeDiffKey] ?? null) : null;

  // Open a file as a viewer tab (from quick-open or a link in the viewer). ensureBuffer fires a read if not
  // yet loaded. Bumping the nonce moves focus to the viewer so it becomes the active view (un-dims it).
  // A target line (from quick-open) is recorded per buffer key so the viewer scrolls to it once
  // the content is ready.
  const [viewerFocusNonce, setViewerFocusNonce] = useState(0);
  const [viewerReveal, setViewerReveal] = useState<{
    key: string;
    line: number;
    nonce: number;
  } | null>(null);
  const clearViewerReveal = useCallback(() => setViewerReveal(null), []);
  const openViewer = useCallback(
    (
      repoPath: string,
      relPath: string,
      line?: number | null,
      encoding?: TextEncoding,
    ): string => {
      const kind = mediaKind(relPath);
      const key =
        kind !== null
          ? ensureMediaBuffer(repoPath, relPath, kind)
          : ensureBuffer(repoPath, relPath, encoding);
      openViewerTab(key);
      setViewerFocusNonce((n) => n + 1);
      if (kind === null && typeof line === "number" && line > 0) {
        showViewerText(key);
        setViewerReveal((prev) => ({
          key,
          line,
          nonce: (prev?.nonce ?? 0) + 1,
        }));
      }
      return key;
    },
    [openViewerTab, ensureBuffer, ensureMediaBuffer, showViewerText],
  );

  const listRepoFiles = useCallback(
    async (repoPath: string): Promise<string[]> => {
      const { files } = await filesListApi.list({
        kind: "path",
        dir: repoPath,
      });
      const prefix = `${repoPath}/`;
      return files
        .filter((file) => file.path.startsWith(prefix))
        .map((file) => file.path.slice(prefix.length));
    },
    [filesListApi],
  );

  // Quick-open palette (Cmd+P) lists the org of the Cockpit Terminal it opens over. From a Viewer or
  // Diff tab no terminal is active, so it falls back to the last one that was.
  const lastActiveCwd = useRef<string | null>(null);
  useEffect(() => {
    if (activeSession?.cwd !== undefined)
      lastActiveCwd.current = activeSession.cwd;
  }, [activeSession?.cwd]);
  const [quickOpen, setQuickOpen] = useState<{ cwd: string | null } | null>(
    null,
  );
  const openQuickOpen = useCallback((): void => {
    setQuickOpen({ cwd: activeSession?.cwd ?? lastActiveCwd.current });
  }, [activeSession?.cwd]);
  const closeQuickOpen = useCallback((): void => {
    setQuickOpen(null);
  }, []);

  // Open a file's diff as a diff tab.
  const [diffFocusNonce, setDiffFocusNonce] = useState(0);
  const openDiff = useCallback(
    (
      repoPath: string,
      relPath: string,
      staged: boolean,
      untracked: boolean,
    ): void => {
      openDiffTab(ensureDiff(repoPath, relPath, diffSide(staged, untracked)));
      setDiffFocusNonce((n) => n + 1);
    },
    [openDiffTab, ensureDiff],
  );

  // Focus the Memo editor when its tab becomes active (its own nonce, not the terminal's), mirroring
  // the viewer/diff focus-on-open so clicking onto the Memo tab moves the caret into the editor.
  const [memoFocusNonce, setMemoFocusNonce] = useState(0);
  useEffect(() => {
    if (activeMemoKey !== null) setMemoFocusNonce((n) => n + 1);
  }, [activeMemoKey]);
  // The editor is mounted only while its tab is active, so where it was scrolled to is kept here.
  const memoViewState = useRef<MemoViewState | null>(null);
  // Tab close removes both the tab and its viewer/diff buffer immediately (read-only, no prompt).
  const closeTabByKey = useCallback(
    (key: string): void => {
      closeTab(key);
      closeViewerBuffer(key);
      closeDiff(key);
    },
    [closeTab, closeViewerBuffer, closeDiff],
  );
  // A user's close intent spares pinned tabs; lifecycle closes (file deleted/renamed) keep using
  // closeTabByKey directly to bypass this guard.
  const requestCloseTab = useCallback(
    (key: string): void => {
      if (isPinned(tabsState, key)) return;
      closeTabByKey(key);
    },
    [tabsState, closeTabByKey],
  );
  // "Close all" spares pinned tabs (the point of pinning), matching the VS Code convention.
  const closeAllTabs = useCallback((): void => {
    for (const tab of tabsState.tabs) {
      const key = tabKey(tab);
      if (!isPinned(tabsState, key)) closeTabByKey(key);
    }
  }, [tabsState, closeTabByKey]);

  const { copyToast, flashCopyToast } = useCopyToast();
  const { localNotices, showLocalNotice, clearLocalNotice } = useLocalNotices();
  const [memoSaver] = useState(() =>
    createMemoSaver(
      () => store.getSnapshot().memo,
      (text, signal) => reposApi.setMemo(text, signal),
      (text) => {
        store.markMemoSaved(text);
        clearLocalNotice("memo-save");
      },
    ),
  );
  // A failed/timed-out save leaves the buffer dirty (onSaved didn't run); surface it so the user knows
  // to retry rather than assuming it saved.
  const saveMemo = useCallback(
    (text: string): void => {
      void memoSaver.save(text).catch((error: unknown) => {
        showLocalNotice("memo-save", memoSaveFailureNotice(error, t, "save"));
      });
    },
    [memoSaver, showLocalNotice, t],
  );
  const showUpdateSaveFailure = useCallback(
    (error: unknown): void =>
      showLocalNotice("memo-update", memoSaveFailureNotice(error, t, "update")),
    [showLocalNotice, t],
  );
  const showFailure = useCallback(
    ({ key, notice }: FailureNotice): void => showLocalNotice(key, notice),
    [showLocalNotice],
  );
  const showUpdateFailure = useCallback(
    (detail: string | null): void =>
      showFailure(updateFailureNotice(detail, t)),
    [showFailure, t],
  );
  const selfUpdate = useSelfUpdate(
    control,
    flashCopyToast,
    t,
    memoSaver.flush,
    showUpdateSaveFailure,
    showUpdateFailure,
  );
  const toasts = useMemo(
    () => [...notifications, ...localNotices],
    [notifications, localNotices],
  );
  useBeforeUnloadGuard(memoEnabled && memoDirty(memo));
  const savingMemoForQuit = useQuitGuard(
    () => memoEnabled && memoDirty(store.getSnapshot().memo),
    memoSaver.flush,
  );
  useEditMenuHistory();
  useBrowserLinks();

  // Delete (dismiss) notifications from the read tab; shared by the ACTIVITY and NOTIFICATION views.
  const deleteNotifications = useCallback(
    (ids: readonly string[]): void => {
      for (const id of ids) control.send({ t: "notification.dismiss", id });
      flashCopyToast(t("toast.notificationsDeleted", { count: ids.length }));
    },
    [control, flashCopyToast, t],
  );
  const { copySessionIdByCockpitTerminalId } = useClipboardCopy(
    cockpitTerminals,
    flashCopyToast,
  );

  // Copy the absolute path of the file open in the viewer (the copy button at the left of the header).
  const copyViewerPath = useCallback(
    (key: string): void => {
      const path = viewerPathOf(key);
      if (path === null) return;
      void navigator.clipboard?.writeText(path).then(
        () => flashCopyToast(t("toast.pathCopied")),
        () => undefined,
      );
    },
    [viewerPathOf, flashCopyToast, t],
  );

  // Open a file dropped from Finder in the viewer (content read in the WebView; no repo read).
  const openExternalFile = useCallback(
    (name: string, content: string): void => {
      openViewerTab(openExternalViewer(name, content));
      setViewerFocusNonce((n) => n + 1);
    },
    [openViewerTab, openExternalViewer],
  );
  const openExternalMediaFile = useCallback(
    (name: string, file: File, kind: MediaKind): void => {
      openViewerTab(openExternalMedia(name, file, kind));
      setViewerFocusNonce((n) => n + 1);
    },
    [openViewerTab, openExternalMedia],
  );
  const showUnreadableFile = useCallback(
    (name: string, error: FileDropError): void =>
      showFailure(
        unreadableFileNotice(name, error, fileSizeLimits.maxBytes, t),
      ),
    [showFailure, t, fileSizeLimits.maxBytes],
  );
  const fileDrop = useFileDrop(
    openExternalFile,
    openExternalMediaFile,
    showUnreadableFile,
    fileSizeLimits.maxBytes,
  );
  const draggedPaths = useMemo(() => draggedPathsReader(), []);
  const showDroppedFilesFailed = useCallback(
    (error: unknown): void => showFailure(droppedFilesFailureNotice(error, t)),
    [showFailure, t],
  );
  const showDroppedItemsSkipped = useCallback(
    (count: number): void => showFailure(droppedItemsSkippedNotice(count, t)),
    [showFailure, t],
  );
  const dropOnTerminal = useTerminalFileDrop({
    api: photosApi,
    target: pasteTarget,
    draggedPaths,
    attached: shownTerminalAttached,
    write: writeToShownTerminal,
    openInViewer: fileDrop.openFiles,
    onPasted: focusSelectedTerminal,
    onSkipped: showDroppedItemsSkipped,
    onFailed: showDroppedFilesFailed,
  });

  // Files from Cmd+O and from macOS (open -a, Open With) open read-only in the viewer, media as media.
  const openPicked = useCallback(
    (picked: readonly PickedFile[]): void =>
      openPickedFiles(
        picked,
        openExternalFile,
        openExternalMediaFile,
        showUnreadableFile,
      ),
    [openExternalFile, openExternalMediaFile, showUnreadableFile],
  );
  const showOpenFailed = useCallback(
    (error: unknown): void => showFailure(openFilesFailureNotice(error, t)),
    [showFailure, t],
  );
  const showFsFailure = useCallback(
    (operation: FsOperation, name: string, error: unknown): void =>
      showFailure(fsFailureNotice(operation, name, error, t)),
    [showFailure, t],
  );
  const openFileFromDialog = useCallback((): void => {
    void pickAndReadFiles(
      t("openFile.dialogTitle"),
      fileSizeLimits.maxBytes,
    ).then(openPicked, showOpenFailed);
  }, [t, openPicked, showOpenFailed, fileSizeLimits.maxBytes]);
  const showOpenedFilesListenFailed = useCallback(
    (error: unknown): void =>
      showFailure(openedFilesListenFailureNotice(error, t)),
    [showFailure, t],
  );
  useOpenedFiles(
    openPicked,
    showOpenFailed,
    showOpenedFilesListenFailed,
    fileSizeLimits.maxBytes,
  );

  const copyWithToast = useCallback(
    (
      text: string,
      toastKey: "toast.pathCopied" | "toast.linkCopied" | "toast.copied",
    ): void => {
      void navigator.clipboard?.writeText(text).then(
        () => flashCopyToast(t(toastKey)),
        () => undefined,
      );
    },
    [flashCopyToast, t],
  );

  // Copy the absolute path of the file open in the diff (the copy button at the left of the header).
  const copyDiffPath = useCallback(
    (repoPath: string, relPath: string): void =>
      copyWithToast(`${repoPath}/${relPath}`, "toast.pathCopied"),
    [copyWithToast],
  );

  const copySessionLink = useCallback(
    (url: string): void => copyWithToast(url, "toast.linkCopied"),
    [copyWithToast],
  );

  const openSessionImage = useCallback(
    (image: SessionImage): void => {
      if (cockpitTerminalsApi === undefined || activeSess === null) return;
      cockpitTerminalsApi.image(activeSess, image.key).then(
        (bytes) => {
          const file = sessionImageFile(image, bytes);
          openExternalMediaFile(file.name, file, "image");
        },
        (error: unknown) => showFailure(sessionImageFailureNotice(error, t)),
      );
    },
    [cockpitTerminalsApi, activeSess, openExternalMediaFile, showFailure, t],
  );

  const copiedFromTerminal = useCallback(
    (): void => flashCopyToast(t("toast.copied")),
    [flashCopyToast, t],
  );

  const copyPastedText = useCallback(
    (pastedText: PastedText): void => {
      if (cockpitTerminalsApi === undefined || activeSess === null) return;
      const text = cockpitTerminalsApi.pastedText(activeSess, pastedText.key);
      text.catch((error: unknown) =>
        showFailure(pastedTextFailureNotice(error, t)),
      );
      if (navigator.clipboard === undefined) return;
      void copyTextLater(text, navigator.clipboard, {
        copied: () => flashCopyToast(t("toast.copied")),
        failed: (error) => showFailure(pastedTextCopyFailureNotice(error, t)),
      });
    },
    [cockpitTerminalsApi, activeSess, showFailure, flashCopyToast, t],
  );

  const openPastedText = useCallback(
    (pastedText: PastedText): void => {
      if (cockpitTerminalsApi === undefined || activeSess === null) return;
      cockpitTerminalsApi.pastedText(activeSess, pastedText.key).then(
        (text) => openExternalFile(pastedTextFileName(pastedText), text),
        (error: unknown) => showFailure(pastedTextFailureNotice(error, t)),
      );
    },
    [cockpitTerminalsApi, activeSess, openExternalFile, showFailure, t],
  );

  const copyCommitHash = useCallback(
    (commit: SessionCommit): void => copyWithToast(commit.sha, "toast.copied"),
    [copyWithToast],
  );

  const openCommit = useCallback(
    (commit: SessionCommit): void => {
      if (cockpitTerminalsApi === undefined || activeSess === null) return;
      cockpitTerminalsApi.commitPatch(activeSess, commit.sha).then(
        (patch) => openExternalFile(commitPatchFileName(commit), patch),
        (error: unknown) => showFailure(commitPatchFailureNotice(error, t)),
      );
    },
    [cockpitTerminalsApi, activeSess, openExternalFile, showFailure, t],
  );

  const copyStatsRow = useCallback(
    (text: string): void => copyWithToast(text, "toast.copied"),
    [copyWithToast],
  );

  // Copy arbitrary text (context-menu path copies) with the shared "path copied" toast.
  const copyExplorerText = useCallback(
    (text: string): void => copyWithToast(text, "toast.pathCopied"),
    [copyWithToast],
  );

  const closeViewerTabByBufferKey = useCallback(
    (bufferKey: string): void => {
      closeTabByKey(tabKey({ kind: "viewer", id: bufferKey }));
      closeViewerBuffer(bufferKey);
    },
    [closeTabByKey, closeViewerBuffer],
  );

  const handlePathRenamed = useCallback(
    (repoPath: string, oldRel: string, newRel: string): void => {
      const affected = viewersAffectedByRename(
        viewerBuffers,
        repoPath,
        oldRel,
        newRel,
      );
      if (affected.length === 0) return;
      const previousActiveKey = tabsState.activeKey;
      const activeAffected = affected.find((a) => a.key === activeViewerKey);
      const viewerTabKey = (id: string): string =>
        tabKey({ kind: "viewer", id });
      const reopen = (a: RenamedViewer): void => {
        const old = viewerBuffers[a.key];
        const encoding = old === undefined ? undefined : encodingOf(old);
        const wasPinned = isPinned(tabsState, viewerTabKey(a.key));
        const key = openViewer(repoPath, a.newRelPath, null, encoding);
        if (wasPinned) pinTabByKey(viewerTabKey(key));
      };
      for (const a of affected) closeViewerTabByBufferKey(a.key);
      for (const a of affected) {
        if (a !== activeAffected) reopen(a);
      }
      if (activeAffected !== undefined) {
        reopen(activeAffected);
      } else if (previousActiveKey !== null) {
        activateTabByKey(previousActiveKey);
      }
    },
    [
      viewerBuffers,
      tabsState,
      activeViewerKey,
      closeViewerTabByBufferKey,
      openViewer,
      activateTabByKey,
      pinTabByKey,
    ],
  );

  // Rename a file from a viewer tab's context menu, then follow it in the open tabs.
  const renameFileFromTab = useCallback(
    (repoPath: string, relPath: string, newName: string): void => {
      const current = relPath.slice(relPath.lastIndexOf("/") + 1);
      if (newName === "" || newName === current) return;
      if (!isSinglePathSegment(newName)) {
        showFsFailure("rename", current, new InvalidFileNameError(newName));
        return;
      }
      void fsApi.rename(repoPath, relPath, newName).then(
        (newRel) => handlePathRenamed(repoPath, relPath, newRel),
        (err: unknown) => showFsFailure("rename", current, err),
      );
    },
    [fsApi, handlePathRenamed, showFsFailure],
  );

  // Commit the conversation header / tab title edit and persist it keyed by cockpitTerminalId (the owned-mode
  // session UUID, preserved across resume/restore). name (repository) is stored alongside for the
  // display-time match. For non-UUID windows (unbound/plain-shell), commitTitle is a no-op.
  const handleCommitConversationTitle = useCallback(
    (cockpitTerminalId: string, name: string, value: string): void => {
      setConversationTitles((prev) => {
        const next = commitTitle(prev, cockpitTerminalId, name, value);
        saveConversationTitles(viewStorage, next);
        return next;
      });
    },
    [viewStorage],
  );

  // Copy label to stamp on the next added cockpit terminal, set by a duplicate and consumed by the
  // effect below when the fork appears. A plain new session clears it so a never-fulfilled duplicate
  // can't leak its label onto an unrelated later window.
  const pendingDuplicateLabelRef = useRef<string | null>(null);

  // Names this window's terminal view in a start or restart, so the server starts the terminal at
  // this view's size rather than whichever view reported a size last. While the view has no term
  // open (its terminal is popped out, or there is none), the size it measured stands in.
  const askingView = useCallback((): Partial<
    { termId: string } & TerminalSize
  > => {
    const termId = session.getTermId();
    if (termId !== null) return { termId };
    return session.getViewSize() ?? {};
  }, [session]);

  // Create a new session and, on the immediately following state.sync, auto-switch the
  // main area to the new window (markNewRequested). Shared by the Cmd+N, list onNew and
  // "New session with options" paths; `claudeArgs` go to that one launch.
  const newSession = useCallback(
    (org: string, claudeArgs: string[] = []): void => {
      pendingDuplicateLabelRef.current = null;
      store.markNewRequested();
      const listed = cockpitTerminalsRef.current;
      const sent = control.send({
        t: "cockpitTerminal.new",
        org,
        ...(claudeArgs.length > 0 ? { claudeArgs } : {}),
        ...askingView(),
      });
      if (sent) startLog.begin("new", listed);
    },
    [store, control, askingView, startLog],
  );

  // Launch a new independent cockpit terminal that forks the source session. No-op for sessions without a
  // sid (claude not started); the caller disables the menu. A fork copies the transcript, so the new
  // window would inherit the source's list label verbatim; stamp a `(N) ` copy marker to tell them apart.
  const duplicateSession = useCallback(
    (cockpitTerminalId: string): void => {
      const source = cockpitTerminals.find(
        (s) => s.cockpitTerminalId === cockpitTerminalId,
      );
      const sid = source == null ? null : claudeSessionId(source);
      if (source == null || sid === null) return;
      const label = (s: (typeof cockpitTerminals)[number]): string =>
        resolveTitle(effectiveCustomTitle(conversationTitles, s), s);
      pendingDuplicateLabelRef.current = nextDuplicateTitle(
        label(source),
        cockpitTerminals.map(label),
      );
      store.markNewRequested();
      const sent = control.send({
        t: "cockpitTerminal.new",
        org: source.org,
        resumeSid: sid,
        ...askingView(),
      });
      if (sent) startLog.begin("duplicate", cockpitTerminals);
    },
    [
      cockpitTerminals,
      conversationTitles,
      store,
      control,
      askingView,
      startLog,
    ],
  );

  // Relaunch a terminal whose process has ended. The id is kept, so the server resumes the same
  // conversation instead of starting a new one.
  const restartSession = useCallback(
    (cockpitTerminalId: string): void => {
      control.send({
        t: "cockpitTerminal.restart",
        cockpitTerminalId,
        ...askingView(),
      });
    },
    [control, askingView],
  );

  // Relaunch a terminal with extra claude options for that one launch, ending a running claude first.
  const restartSessionWithOptions = useCallback(
    (cockpitTerminalId: string, claudeArgs: string[]): void => {
      control.send({
        t: "cockpitTerminal.restartWithOptions",
        cockpitTerminalId,
        claudeArgs,
        ...askingView(),
      });
    },
    [control, askingView],
  );

  // Stamp the pending copy label onto the forked window once it lands in state.sync. The added id is
  // detected the same way the store auto-selects it, and the label is persisted like a manual rename.
  const prevCockpitTerminalsRef = useRef<typeof cockpitTerminals>([]);
  useEffect(() => {
    const prev = prevCockpitTerminalsRef.current;
    prevCockpitTerminalsRef.current = cockpitTerminals;
    const label = pendingDuplicateLabelRef.current;
    if (label === null) return;
    const addedId = newestAddedCockpitTerminalId(prev, cockpitTerminals);
    if (addedId === null) return;
    pendingDuplicateLabelRef.current = null;
    const added = cockpitTerminals.find((s) => s.cockpitTerminalId === addedId);
    if (added !== undefined) {
      handleCommitConversationTitle(addedId, added.name, label);
    }
  }, [cockpitTerminals, handleCommitConversationTitle]);

  const onChangeMemo = useCallback(
    (text: string): void => {
      store.setMemoText(text);
    },
    [store],
  );

  useAppKeyboardShortcuts({
    cockpitTerminals,
    orgs,
    activeSess,
    activeKey: tabsState.activeKey,
    handleSelectView,
    toggleLeftArea,
    toggleHelp,
    toggleSettings,
    newSession,
    duplicateSession,
    closeTabByKey: requestCloseTab,
    openQuickOpen,
    openSessionSearch,
    openFile: openFileFromDialog,
  });

  // When all cockpit terminals are removed, release the terminal and stop work regeneration via
  // reconnect. Suspend only on the transition to 0 after having had at least one session
  // (preserves the bootstrap at first startup). Re-attach with resume when they revive.
  const hadSessionsRef = useRef(false);
  useEffect(() => {
    if (cockpitTerminals.length > 0) {
      hadSessionsRef.current = true;
      session.resume();
    } else if (hadSessionsRef.current) {
      session.suspend();
    }
  }, [cockpitTerminals.length, session]);

  // Apply settings pushed by the server's config.json (watch -> config.sync).
  useEffect(() => {
    return control.onMessage((m) => {
      if (m.t !== "config.sync") return;
      notifier.applyServerConfig(m.notifications);
      setNotificationSettings(m.notifications);
      setAccountUsage(m.accountUsage);
      setMemoEnabled(m.memoEnabled);
      setEditor(m.editor);
      setPhotoFolder(m.photoFolder);
      setLaunchPresets(m.launchPresets);
      setFooterThresholds(m.footerThresholds);
      setDashboardSettings(m.dashboard);
      setFileSizeLimits(m.fileSizeLimits);
      setLogFileMaxMb(m.logFileMaxMb);
      setServerLogEnabled(m.serverLogEnabled);
      setOperationsLogEnabled(m.operationsLogEnabled);
      // Apply the display language if the config file has one (unset = null keeps browser detection).
      if (m.language) void i18n.changeLanguage(m.language);
    });
  }, [control, notifier]);

  const saveAccountUsage = useCallback(
    (enabled: boolean): void => {
      setAccountUsage(enabled);
      control.send({ t: "config.setAccountUsage", enabled });
    },
    [control],
  );

  const setMemoEnabledPref = useCallback(
    (enabled: boolean): void => {
      setMemoEnabled(enabled);
      control.send({ t: "config.setMemoEnabled", enabled });
    },
    [control],
  );

  const refreshAccount = useCallback(
    (restartSessions: boolean): void => {
      store.beginAccountAction();
      control.send({ t: "account.refresh", restartSessions });
    },
    [control, store],
  );

  const loginAccount = useCallback((): void => {
    store.beginAccountAction();
    control.send({ t: "account.login" });
  }, [control, store]);

  const logoutAccount = useCallback((): void => {
    store.beginAccountAction();
    control.send({ t: "account.logout" });
  }, [control, store]);

  const saveEditor = useCallback(
    (command: string): void => {
      control.send({ t: "config.setEditor", editor: command });
    },
    [control],
  );

  const savePhotoFolder = useCallback(
    (folder: string): void => {
      control.send({ t: "config.setPhotoFolder", photoFolder: folder });
    },
    [control],
  );

  const saveLaunchPresets = useCallback(
    (presets: LaunchPreset[]): void => {
      setLaunchPresets(presets);
      control.send({ t: "config.setLaunchPresets", launchPresets: presets });
    },
    [control],
  );

  const addLaunchPreset = useCallback(
    (preset: LaunchPreset): void => {
      saveLaunchPresets([...launchPresets, preset]);
    },
    [launchPresets, saveLaunchPresets],
  );

  const saveFooterThresholds = useCallback(
    (thresholds: FooterThresholds): void => {
      setFooterThresholds(thresholds);
      control.send({
        t: "config.setFooterThresholds",
        footerThresholds: thresholds,
      });
    },
    [control],
  );

  const saveDashboard = useCallback(
    (dashboard: DashboardSettings): void => {
      setDashboardSettings(dashboard);
      control.send({ t: "config.setDashboard", dashboard });
    },
    [control],
  );

  const saveFileSizeLimits = useCallback(
    (limits: FileSizeLimits): void => {
      setFileSizeLimits(limits);
      control.send({ t: "config.setFileSizeLimits", fileSizeLimits: limits });
    },
    [control],
  );

  const saveLogFileMaxMb = useCallback(
    (maxMb: number): void => {
      setLogFileMaxMb(maxMb);
      control.send({ t: "config.setLogFileMaxMb", logFileMaxMb: maxMb });
    },
    [control],
  );

  const setServerLogEnabledPref = useCallback(
    (enabled: boolean): void => {
      setServerLogEnabled(enabled);
      control.send({ t: "config.setServerLogEnabled", enabled });
    },
    [control],
  );

  const setOperationsLogEnabledPref = useCallback(
    (enabled: boolean): void => {
      setOperationsLogEnabled(enabled);
      control.send({ t: "config.setOperationsLogEnabled", enabled });
    },
    [control],
  );

  const saveNotifications = useCallback(
    (notifications: NotificationSettings): void => {
      setNotificationSettings(notifications);
      control.send({ t: "config.setNotifications", notifications });
    },
    [control],
  );

  // Every repos.conf write goes through one queue: the server rewrites the whole file per request, so
  // two requests in flight at once (e.g. several display names saved together) would drop one.
  const enqueueReposConfWrite = useMemo(() => createSerialQueue(), []);
  const queuedReposApi = useMemo<ReposApi>(
    () => ({
      ...reposApi,
      add: (path, color) =>
        enqueueReposConfWrite(() => reposApi.add(path, color)),
    }),
    [reposApi, enqueueReposConfWrite],
  );

  // Persist the org display order after a drag reorder; the server reflects it via state.sync.
  const saveOrgOrder = useCallback(
    (nextOrgs: string[]): void => {
      void enqueueReposConfWrite(() => reposApi.setOrgOrder(nextOrgs));
    },
    [reposApi, enqueueReposConfWrite],
  );

  // Persist an org color / alias over REST; the server reflects it via state.sync (a blank value resets).
  const saveOrgColor = useCallback(
    (org: string, color: string): void => {
      void enqueueReposConfWrite(() => reposApi.setColor(org, color));
    },
    [reposApi, enqueueReposConfWrite],
  );
  const saveOrgAlias = useCallback(
    (org: string, alias: string): void => {
      void enqueueReposConfWrite(() => reposApi.setAlias(org, alias));
    },
    [reposApi, enqueueReposConfWrite],
  );

  // Track the Claude Code integration status the server pushes (on connect and after each change).
  useEffect(() => {
    return control.onMessage((m) => {
      if (m.t === "hooks.status") setHooksStatus(m);
    });
  }, [control]);

  // Track the detected Claude Code CLI installations and update progress the server pushes (on connect,
  // and after each runtime.query / runtime.update).
  useEffect(() => {
    return control.onMessage((m) => {
      if (m.t === "runtime.info") setRuntimeInstalls(m.installs);
      if (m.t === "runtime.update.status")
        setRuntimeUpdateStatus({ state: m.state, detail: m.detail });
    });
  }, [control]);

  const refreshRuntime = useCallback((): void => {
    control.send({ t: "runtime.query" });
  }, [control]);

  const updateRuntime = useCallback((): void => {
    setRuntimeUpdateStatus({ state: "running", detail: null });
    control.send({ t: "runtime.update" });
  }, [control]);

  const setHooksRegistered = useCallback(
    (register: boolean): void => {
      control.send({ t: register ? "hooks.register" : "hooks.unregister" });
    },
    [control],
  );

  const toggleBeforeCompaction = useCallback((): void => {
    setBeforeCompactionOpen((prev) => {
      const next = !prev;
      saveFooterBeforeCompactionOpen(viewStorage, next);
      return next;
    });
  }, [viewStorage]);

  const dismissWizard = useCallback((): void => {
    setWizardSeen(true);
    saveFirstRunWizardSeen(viewStorage);
  }, [viewStorage]);

  const enableFromWizard = useCallback((): void => {
    setHooksRegistered(true);
    dismissWizard();
  }, [setHooksRegistered, dismissWizard]);

  // Any exit from onboarding (skip, enable, or decline) also settles the integration prompt, so the
  // standalone setup wizard never pops up right after the user leaves the flow.
  const finishOnboarding = useCallback((): void => {
    setOnboardingStep("done");
    saveOnboardingSeen(viewStorage);
    dismissWizard();
  }, [viewStorage, dismissWizard]);

  const integrationRegistered =
    hooksStatus?.hooksRegistered === true &&
    hooksStatus?.statusLineRegistered === true;

  const startFromWelcome = useCallback((): void => {
    if (integrationRegistered) finishOnboarding();
    else setOnboardingStep("integration");
  }, [integrationRegistered, finishOnboarding]);

  const enableFromOnboarding = useCallback((): void => {
    setHooksRegistered(true);
    finishOnboarding();
  }, [setHooksRegistered, finishOnboarding]);

  const reopenOnboarding = useCallback((): void => {
    setSettingsModalOpen(false);
    setOnboardingStep("welcome");
  }, []);

  // Apply a SETTINGS language change immediately and persist it to config.json. After
  // persisting, watch -> config.sync distributes it to all connections, reflecting it in other clients too.
  const saveLanguage = useCallback(
    (language: Locale): void => {
      void i18n.changeLanguage(language);
      control.send({ t: "config.update", language });
    },
    [control],
  );

  // On-demand "Check for updates" (SETTINGS): send update.check and resolve with the server's
  // update.check.result. Not connected (send=false) / no response (timeout) rejects so the view
  // shows an error. The 15s window covers the server's 10s GitHub request timeout.
  const checkForUpdates = useCallback(
    (): Promise<UpdateCheckResultMessage> =>
      new Promise((resolve, reject) => {
        if (!control.send({ t: "update.check" })) {
          reject(new Error(t("settings.updateError")));
          return;
        }
        let unsubscribe = (): void => {};
        const timer = setTimeout(() => {
          unsubscribe();
          reject(new Error(t("settings.updateError")));
        }, 15000);
        unsubscribe = control.onMessage((m) => {
          if (m.t !== "update.check.result") return;
          clearTimeout(timer);
          unsubscribe();
          resolve(m);
        });
      }),
    [control, t],
  );

  const handleDismissError = (): void => {
    store.clearError();
  };

  // The abnormal notice uses the subscribed controlStatus/termStatus as its re-render
  // trigger and only fills attempt from the snapshot. Since control transitions status every
  // cycle (closed <-> connecting), an attempt update always accompanies a status transition,
  // so this render reads the latest attempt.
  const controlSnap = control.debugSnapshot();
  const abnormal = footerAbnormalNotice(
    {
      status: controlStatus,
      attempt: controlSnap.attempt,
      lastCloseCode: controlSnap.lastCloseCode,
    },
    termStatus,
  );

  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: window-wide receiver for OS file drops, not an interactive widget */}
      <div
        className="app"
        onDragOver={fileDrop.onDragOver}
        onDrop={fileDrop.onDrop}
      >
        <div className="title-bar" data-tauri-drag-region="">
          <AccountIndicator
            email={account.email}
            runningCount={cockpitTerminals.length}
            refreshing={accountRefreshing}
            onRefresh={refreshAccount}
            onLogin={loginAccount}
            onLogout={logoutAccount}
          />
        </div>
        <UpdateBanner
          version={updateVersion}
          updating={selfUpdate.updating}
          onUpdate={selfUpdate.perform}
        />
        <div className="main-row">
          <NavigationBar
            selected={selectedView}
            onSelect={handleSelectView}
            onOpenHelp={() => {
              setSettingsModalOpen(false);
              setHelpModalOpen(true);
            }}
            onOpenSettings={() => {
              setHelpModalOpen(false);
              setSettingsModalOpen(true);
            }}
            badges={{
              activity: activityUnread,
              backgroundTasks: backgroundTasksBadge(
                backgroundRows,
                idleRows.length,
              ),
              notification: systemUnread,
            }}
          />
          {leftArea.phase !== "gone" && leftArea.view !== null && (
            <div
              className="left-area-slot"
              data-motion={motionAttr(leftArea.phase)}
              style={MOTION_STYLE}
              inert={leftArea.phase === "exiting"}
            >
              <aside className="left-area">
                {leftArea.view === "activity" && (
                  <NotificationView
                    title="ACTIVITY"
                    dataView="activity"
                    notifications={nameActivitySessions(
                      activityNotifications,
                      cockpitTerminals,
                      conversationTitles,
                    )}
                    seenIds={seenIds}
                    onMarkRead={markRead}
                    onDelete={deleteNotifications}
                  />
                )}
                {leftArea.view === "backgroundTasks" && (
                  <BackgroundTaskView
                    tasks={backgroundTasks.tasks}
                    fetchedAt={backgroundTasks.fetchedAt}
                    rules={stallRules}
                    onOpenCockpitTerminal={openCockpitTerminal}
                    idleCockpitTerminals={
                      cockpitTerminalsApi === undefined
                        ? undefined
                        : {
                            rows: idleRows,
                            api: cockpitTerminalsApi,
                            orgColors,
                            orgAliases,
                            onCloseCockpitTerminal: (cockpitTerminalId) =>
                              control.send({
                                t: "cockpitTerminal.close",
                                cockpitTerminalId,
                              }),
                          }
                    }
                  />
                )}
                {leftArea.view === "notification" && (
                  <NotificationView
                    notifications={systemNotifications}
                    seenIds={seenIds}
                    onMarkRead={markRead}
                    onDelete={deleteNotifications}
                  />
                )}
              </aside>
            </div>
          )}
          <div className="main-area" data-view="main">
            <TabBar
              tabs={tabsState.tabs}
              activeKey={tabsState.activeKey}
              cockpitTerminals={cockpitTerminals}
              conversationTitles={conversationTitles}
              memoDirty={memoDirty(memo)}
              orgColors={orgColors}
              orgAliases={orgAliases}
              pinnedKeys={tabsState.pinned}
              onActivate={activateTabByKey}
              onClose={requestCloseTab}
              onCloseAll={closeAllTabs}
              onPin={pinTabByKey}
              onUnpin={unpinTabByKey}
              onRename={handleCommitConversationTitle}
              onReorder={reorderTabByKey}
              onDuplicate={duplicateSession}
              onRestart={restartSession}
              onCopySessionId={copySessionIdByCockpitTerminalId}
              onRevealFile={(repoPath, relPath) =>
                void fsApi
                  .reveal(repoPath, relPath)
                  .catch((err: unknown) =>
                    showFsFailure(
                      "reveal",
                      relPath.slice(relPath.lastIndexOf("/") + 1),
                      err,
                    ),
                  )
              }
              onCopyFilePath={(repoPath, relPath) =>
                copyExplorerText(`${repoPath}/${relPath}`)
              }
              onRenameFile={renameFileFromTab}
              poppedOutIds={poppedOut.ids}
              onPopOut={popOut === undefined ? undefined : popOutTerminal}
              loadingCockpitTerminalId={
                slowLoadCockpitTerminalId !== null &&
                poppedOut.ids.has(slowLoadCockpitTerminalId)
                  ? null
                  : slowLoadCockpitTerminalId
              }
            />
            <div className="tab-view">
              {/* biome-ignore lint/a11y/noStaticElementInteractions: receives files dropped on the terminal, not an interactive widget */}
              <div className="terminal-slot" onDrop={dropOnTerminal}>
                <ErrorBoundary
                  fallback={(error, reset) => (
                    <div className="terminal-error" role="alert">
                      <p className="terminal-error-title">
                        {t("terminal.renderError")}
                      </p>
                      <p className="terminal-error-message">{error.message}</p>
                      <button
                        type="button"
                        className="terminal-error-retry"
                        onClick={reset}
                      >
                        {t("common.retry")}
                      </button>
                    </div>
                  )}
                >
                  <TerminalView
                    session={session}
                    focusNonce={focusNonce}
                    resizeNonce={resizeNonce}
                    fontSize={terminalFont.fontSize}
                    renderer={terminalRenderer.renderer}
                    clipboardEditEnabled={clipboardEdit.enabled}
                    onSetClipboardEditEnabled={clipboardEdit.setEnabled}
                    cockpitTerminalId={selectedCockpitTerminalId}
                    clipboardApi={clipboardApi}
                    onSlowLoad={setSlowLoadCockpitTerminalId}
                    claudeTerminalId={
                      activeSession !== undefined &&
                      isClaudeRunning(activeSession.state)
                        ? activeSession.cockpitTerminalId
                        : null
                    }
                    active={
                      selectedCockpitTerminalId !== null &&
                      !poppedOut.ids.has(selectedCockpitTerminalId)
                    }
                    historyApi={cockpitTerminalsApi}
                    onTextCopied={copiedFromTerminal}
                  />
                </ErrorBoundary>
                {photoShelf.shown && photosApi !== undefined && (
                  <PhotoShelf
                    shelf={photoShelf}
                    thumbnailUrl={photosApi.thumbnailUrl}
                  />
                )}
              </div>
              {shownTerminal !== undefined &&
                !poppedOut.ids.has(shownTerminal.cockpitTerminalId) && (
                  <StartupCard
                    cockpitTerminalId={shownTerminal.cockpitTerminalId}
                    step={shownTerminal.startupStep}
                  />
                )}
              {controlStatus === "open" &&
                cockpitTerminals.length === 0 &&
                activeViewerKey === null &&
                activeDiffKey === null &&
                activeMemoKey === null && <EmptyMainArea />}
              {controlStatus === "open" &&
                cockpitTerminals.length > 0 &&
                activeSess === null &&
                activeViewerKey === null &&
                activeDiffKey === null &&
                activeMemoKey === null && <NoTabOpen />}
              {activeSess !== null && poppedOut.ids.has(activeSess) && (
                <PoppedOutNotice
                  onShow={() => poppedOut.show(activeSess)}
                  onReturn={() => poppedOut.returnToMain(activeSess)}
                />
              )}
              {activeBuffer !== null && activeViewerKey !== null && (
                <Viewer
                  key={activeViewerKey}
                  buffer={activeBuffer}
                  onTogglePreview={() => toggleViewerPreview(activeViewerKey)}
                  onEncodingChange={(encoding) =>
                    setViewerEncoding(activeViewerKey, encoding)
                  }
                  onCopyPath={() => copyViewerPath(activeViewerKey)}
                  onOpenAnyway={() => openViewerAnyway(activeViewerKey)}
                  focusNonce={viewerFocusNonce}
                  revealLine={
                    viewerReveal?.key === activeViewerKey
                      ? viewerReveal.line
                      : undefined
                  }
                  revealNonce={
                    viewerReveal?.key === activeViewerKey
                      ? viewerReveal.nonce
                      : undefined
                  }
                  onRevealed={clearViewerReveal}
                  listRepoFiles={listRepoFiles}
                  onOpenFile={openViewer}
                />
              )}
              {activeDiffBuffer !== null && activeDiffKey !== null && (
                <DiffView
                  key={activeDiffKey}
                  buffer={activeDiffBuffer}
                  onToggleLayout={() => toggleDiffLayout(activeDiffKey)}
                  onCopyPath={() =>
                    copyDiffPath(
                      activeDiffBuffer.repoPath,
                      activeDiffBuffer.relPath,
                    )
                  }
                  onOpenInEditor={() =>
                    void gitApi
                      .open(activeDiffBuffer.repoPath, activeDiffBuffer.relPath)
                      .catch((err: unknown) =>
                        showFailure(
                          openInEditorFailureNotice(
                            activeDiffBuffer.relPath.slice(
                              activeDiffBuffer.relPath.lastIndexOf("/") + 1,
                            ),
                            err,
                            t,
                          ),
                        ),
                      )
                  }
                  focusNonce={diffFocusNonce}
                />
              )}
              {activeMemoKey !== null && (
                <MemoEditor
                  buffer={memo}
                  onChange={onChangeMemo}
                  onSave={saveMemo}
                  focusNonce={memoFocusNonce}
                  viewState={memoViewState}
                />
              )}
            </div>
            {activeSess !== null && (
              <SessionStatusFooter
                usage={activeSessionUsage}
                model={activeSessionModel}
                accentColor={activeSessionAccent}
                thresholds={footerThresholds}
                beforeCompactionOpen={beforeCompactionOpen}
                onToggleBeforeCompaction={toggleBeforeCompaction}
              />
            )}
          </div>
          <aside className="right-column">
            <CockpitTerminalListView
              cockpitTerminals={cockpitTerminals}
              orgs={orgs}
              orgColors={orgColors}
              orgAliases={orgAliases}
              conversationTitles={conversationTitles}
              connected={controlStatus === "open"}
              selectedCockpitTerminalId={activeSess}
              onSelect={store.selectCockpitTerminal}
              onFocusTerminal={focusSelectedTerminal}
              onNew={newSession}
              onNewWithOptions={newSession}
              onClose={(cockpitTerminalId) =>
                control.send({ t: "cockpitTerminal.close", cockpitTerminalId })
              }
              onAddOrg={() => setAddOrgOpen(true)}
              onDuplicate={duplicateSession}
              onRestart={restartSession}
              onRestartWithOptions={restartSessionWithOptions}
              launchPresets={launchPresets}
              onSaveLaunchPreset={addLaunchPreset}
              onCopySessionId={copySessionIdByCockpitTerminalId}
              onRename={handleCommitConversationTitle}
              onReorderOrgs={saveOrgOrder}
              onReorderRows={(order) =>
                control.send({ t: "cockpitTerminal.reorder", order })
              }
              poppedOutIds={poppedOut.ids}
              stalledShellIds={stalledShellIds}
            />
            {activeSess !== null && (
              <SessionInfoToolbar
                tabs={sessionInfoTabs}
                counts={sessionInfoCounts}
                unpushedCommit={hasUnpushedCommit(activeSessionCommits.commits)}
                openTab={sessionInfo.tab}
                onOpen={sessionInfo.show}
              />
            )}
            <SessionInfoPane lines={activeSessionPaneLines} />
          </aside>
        </div>
        {quickOpen !== null && (
          <QuickOpen
            api={filesListApi}
            activeCwd={quickOpen.cwd}
            orgColors={orgColors}
            orgAliases={orgAliases}
            onOpen={(file, line) => {
              openViewer(repoPathOfListedFile(file), file.relPath, line);
              closeQuickOpen();
            }}
            onClose={closeQuickOpen}
          />
        )}
        {sessionSearchOpen && cockpitTerminalsApi !== undefined && (
          <SessionSearch
            api={cockpitTerminalsApi}
            titleOf={titleOfCockpitTerminal}
            onOpen={openSearchHit}
            onClose={closeSessionSearch}
          />
        )}
        {helpModalOpen && <HelpModal onClose={() => setHelpModalOpen(false)} />}
        {settingsModalOpen && (
          <SettingsModal
            language={i18n.language}
            onSaveLanguage={saveLanguage}
            fontSize={terminalFont.fontSize}
            onIncreaseFontSize={terminalFont.increase}
            onDecreaseFontSize={terminalFont.decrease}
            onResetFontSize={terminalFont.reset}
            canIncreaseFontSize={terminalFont.canIncrease}
            canDecreaseFontSize={terminalFont.canDecrease}
            canResetFontSize={terminalFont.canReset}
            onAddOrg={() => setAddOrgOpen(true)}
            orgs={orgs}
            orgAliases={orgAliases}
            orgColors={orgColors}
            onSaveColor={saveOrgColor}
            onSaveAlias={saveOrgAlias}
            onCheckForUpdates={checkForUpdates}
            clipboardEditModal={clipboardEdit.enabled}
            onSetClipboardEditModal={clipboardEdit.setEnabled}
            accountUsage={accountUsage}
            onSetAccountUsage={saveAccountUsage}
            memoEnabled={memoEnabled}
            onSetMemoEnabled={setMemoEnabledPref}
            editor={editor ?? ""}
            onSaveEditor={saveEditor}
            photoFolder={photoFolder}
            onSavePhotoFolder={savePhotoFolder}
            footerThresholds={footerThresholds}
            dashboard={dashboardSettings ?? undefined}
            onSaveDashboard={saveDashboard}
            fileSizeLimits={fileSizeLimits}
            onSaveFileSizeLimits={saveFileSizeLimits}
            logFileMaxMb={logFileMaxMb}
            onSaveLogFileMaxMb={saveLogFileMaxMb}
            serverLogEnabled={serverLogEnabled}
            operationsLogEnabled={operationsLogEnabled}
            onSetServerLogEnabled={setServerLogEnabledPref}
            onSetOperationsLogEnabled={setOperationsLogEnabledPref}
            onSaveFooterThresholds={saveFooterThresholds}
            stallRules={stallRules}
            onSaveStallRules={saveStallRules}
            notificationSettings={notificationSettings}
            onSetNotifications={saveNotifications}
            launchPresets={launchPresets}
            onSaveLaunchPresets={saveLaunchPresets}
            hooksStatus={hooksStatus ?? undefined}
            onSetHooksRegistered={setHooksRegistered}
            runtimeInstalls={runtimeInstalls}
            runtimeUpdateStatus={runtimeUpdateStatus}
            onRefreshRuntime={refreshRuntime}
            onUpdateRuntime={updateRuntime}
            renderer={terminalRenderer.renderer}
            onSetRenderer={terminalRenderer.setRenderer}
            onOpenDevtools={canOpenDevtools() ? openDevtools : undefined}
            onOpenDebugPanel={() => setDebugPanelOpen(true)}
            onShowOnboarding={reopenOnboarding}
            onClose={() => setSettingsModalOpen(false)}
          />
        )}
        {addOrgOpen && (
          <AddOrgModal
            api={queuedReposApi}
            onClose={() => setAddOrgOpen(false)}
            onAdded={(org) => flashCopyToast(t("addOrg.added", { org }))}
          />
        )}
        {accountUsageModalOpen && (
          <AccountUsageModal
            enabled={accountUsage}
            runningCount={cockpitTerminals.filter((s) => s.sid).length}
            onEnable={() => saveAccountUsage(true)}
            onClose={() => setAccountUsageModalOpen(false)}
          />
        )}
        {usageWarningShown &&
          accountLimits?.fiveHour?.resetsAt !== undefined && (
            <UsageLimitWarningDialog
              remainingPercent={usageRemainingPercent(
                accountLimits.fiveHour.usedPercent,
              )}
              unlockTime={fmtResetClock(accountLimits.fiveHour.resetsAt, {
                now: Date.now(),
              })}
              onClose={usageWarning.dismiss}
            />
          )}
        {onboardingStep === "welcome" && (
          <WelcomeOnboardingModal
            onStart={startFromWelcome}
            onSkip={finishOnboarding}
          />
        )}
        {onboardingStep === "integration" && (
          <FirstRunSetupWizard
            statusLineConflict={hooksStatus?.statusLineConflict ?? false}
            onEnable={enableFromOnboarding}
            onDismiss={finishOnboarding}
          />
        )}
        {onboardingStep === "done" &&
          shouldShowFirstRunWizard(wizardSeen, hooksStatus) && (
            <FirstRunSetupWizard
              statusLineConflict={hooksStatus?.statusLineConflict ?? false}
              onEnable={enableFromWizard}
              onDismiss={dismissWizard}
            />
          )}
        {crashLog !== null && (
          <CrashReportModal log={crashLog} onClose={dismissCrash} />
        )}
        {sessionInfo.tab !== null && activeSession !== undefined && (
          <SessionInfoModal
            cockpitTerminalId={activeSession.cockpitTerminalId}
            sessionTitle={resolveTitle(
              effectiveCustomTitle(conversationTitles, activeSession),
              activeSession,
            )}
            tabs={sessionInfoTabs}
            counts={sessionInfoCounts}
            tab={sessionInfo.tab}
            onTab={sessionInfo.show}
            onClose={closeSessionInfo}
            links={activeSessionLinks}
            faviconUrl={cockpitTerminalsApi?.faviconUrl}
            onCopyLink={copySessionLink}
            images={activeSessionImages}
            imageUrl={activeSessionImageUrl}
            onOpenImage={openSessionImage}
            pastedTexts={activeSessionPastedTexts}
            onCopyPastedText={copyPastedText}
            onOpenPastedText={openPastedText}
            commits={activeSessionCommits}
            onCopyCommit={copyCommitHash}
            onOpenCommit={openCommit}
            statsEvents={activeSessionStats}
            onCopyStatsRow={copyStatsRow}
            loadSubagentSteps={loadSubagentSteps}
            timelineRowRequest={
              timelineRowRequest?.cockpitTerminalId ===
              activeSession.cockpitTerminalId
                ? timelineRowRequest
                : null
            }
            onWentToTimelineRow={wentToTimelineRow}
          />
        )}
        {dashboardFrame !== null && (
          <DashboardOverlay
            frame={dashboardFrame}
            showNonce={dashboardShowNonce}
            onClose={dismissDashboard}
          />
        )}
        <Toaster notifications={toasts} />
        <SessionToaster
          toasts={sessionToasts}
          onActivate={activateSessionToast}
          onDismiss={store.dismissSessionToast}
          max={notificationSettings.maxVisibleToasts}
        />
        {copyToast !== null && (
          <div className="copy-toast" role="status" aria-live="polite">
            {copyToast}
          </div>
        )}
        {debugPanelOpen && (
          <DebugView
            control={control}
            session={session}
            cockpitTerminals={cockpitTerminals}
            onClose={() => setDebugPanelOpen(false)}
          />
        )}
        <footer className="status-bar">
          <AccountUsageFooter
            limits={accountLimits}
            enabled={accountUsage}
            onRequestEnable={() => setAccountUsageModalOpen(true)}
            thresholds={footerThresholds.usagePercent}
          />
          {abnormal !== null && (
            <span className="status-error">{abnormal}</span>
          )}
          <LimitIndicator count={limitedCount} />
        </footer>
        {lastError !== null && (
          <ErrorDialog message={lastError} onDismiss={handleDismissError} />
        )}
        {savingMemoForQuit && <QuitSaveOverlay />}
      </div>
      {selfUpdate.updating && <UpdateOverlay />}
    </>
  );
}
