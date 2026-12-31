/**
 * Which source files describe behaviour that a Help topic explains. A pull request that changes one
 * of these files must update that topic in every locale, or say in its body why the Help still holds.
 * Paths are relative to `packages/client/src/`; tests and stylesheets are never matched.
 * Kept free of imports so the CI script can load it with Node's type stripping.
 */
export const HELP_TOPIC_SOURCES: Readonly<Record<string, readonly string[]>> = {
  "repos-conf": [
    "ui/ReposConfGuide.tsx",
    "ui/FirstRunSetupWizard.tsx",
    "ui/AddOrgModal.tsx",
    "ui/OrgAppearanceEditor.tsx",
    "lib/first-run-wizard.ts",
  ],
  keybindings: [
    "ui/useAppKeyboardShortcuts.ts",
    "ui/views.ts",
    "ui/terminal-key-handler.ts",
    "ui/usePhotoShelf.ts",
  ],
  navigation: [
    "ui/NavigationBar.tsx",
    "ui/views.ts",
    "ui/useViewSelection.ts",
    "ui/BackgroundTaskView.tsx",
    "ui/useBackgroundTasks.ts",
  ],
  "session-list": [
    "ui/CockpitTerminalListView.tsx",
    "ui/SessionRow.tsx",
    "ui/SessionContextMenu.tsx",
    "ui/LaunchOptionsForm.tsx",
    "ui/launch-options-text.ts",
    "ui/LaunchPresetsField.tsx",
    "ui/SessionStateIcons.tsx",
    "ui/IdleCockpitTerminalGroup.tsx",
    "ui/useSessionContextMenu.ts",
    "ui/useRowRename.ts",
    "ui/useSessionListFocus.ts",
    "ui/useTrashDelete.ts",
    "ui/trash-delete-model.ts",
    "ui/session-list-model.ts",
  ],
  notifications: [
    "ui/NotificationView.tsx",
    "ui/notification-glyph.ts",
    "ui/NotificationSettingsField.tsx",
    "ui/useSeenNotifications.ts",
    "ui/useActivityAutoRead.ts",
    "lib/activity-sessions.ts",
    "lib/viewed-terminals.ts",
    "lib/notify.ts",
    "lib/notify-sound.ts",
    "lib/notifications-seen.ts",
  ],
  session: [
    "ui/TerminalView.tsx",
    "ui/TerminalFindBar.tsx",
    "ui/TerminalContextMenu.tsx",
    "ui/PastePreviewPopover.tsx",
    "ui/ClipboardEditModal.tsx",
    "lib/terminal-hard-wrap.ts",
    "lib/terminal-code-span.ts",
    "lib/terminal-links.ts",
    "ui/useTerminalFind.ts",
    "ui/usePastePreview.ts",
    "ui/useClipboardCopy.ts",
    "ui/useTabRename.ts",
    "ui/SessionStatusFooter.tsx",
    "ui/SessionInfoToolbar.tsx",
    "ui/SessionInfoPane.tsx",
    "ui/SessionInfoModal.tsx",
    "ui/useSessionInfoTab.ts",
    "ui/SessionInfoSection.tsx",
    "ui/SessionStats.tsx",
    "ui/SessionSearch.tsx",
    "ui/useSessionSearch.ts",
    "session/session-search.ts",
    "ui/SessionLinksSection.tsx",
    "ui/SessionImagesSection.tsx",
    "ui/useSessionImages.ts",
    "session/session-images.ts",
    "ui/SessionPastedTextsSection.tsx",
    "ui/usePastedTexts.ts",
    "session/session-pasted-texts.ts",
    "ui/SessionCommitsSection.tsx",
    "ui/useSessionCommits.ts",
    "session/session-commits.ts",
    "ui/PhotoShelf.tsx",
    "ui/usePhotoShelf.ts",
    "lib/photo-shelf-handled.ts",
    "api/photos.ts",
    "ui/useTerminalFileDrop.ts",
    "lib/dragged-paths.ts",
  ],
  viewer: [
    "viewer/",
    "ui/Viewer.tsx",
    "ui/DelimitedTable.tsx",
    "ui/HtmlFrame.tsx",
    "ui/QuickOpen.tsx",
    "ui/useViewer.ts",
    "ui/viewer-editor.ts",
    "ui/usePreviewFind.ts",
    "ui/useOpenedFiles.ts",
  ],
  logs: ["ui/LogFilesField.tsx"],
};

/** Whether a map entry (a file, or a directory when it ends with `/`) covers a client-relative path. */
export function entryCovers(entry: string, clientPath: string): boolean {
  return entry.endsWith("/")
    ? clientPath.startsWith(entry)
    : clientPath === entry;
}

const CLIENT_SRC = "packages/client/src/";
const HELP_CONTENT =
  /^packages\/client\/src\/help\/content\/([^/]+)\/\d+[-_](.+)\.md$/i;
export const HELP_LOCALES = ["en", "ja"] as const;

/** Whether a client-relative path is source code that the topic map applies to. */
export function isMappableSource(clientPath: string): boolean {
  return /\.tsx?$/.test(clientPath) && !/\.test\.tsx?$/.test(clientPath);
}

/** Topic ids whose source files appear among the changed (repo-relative) paths. */
export function topicsWithChangedSources(
  changedFiles: readonly string[],
): Set<string> {
  const topics = new Set<string>();
  for (const file of changedFiles) {
    if (!file.startsWith(CLIENT_SRC)) continue;
    const clientPath = file.slice(CLIENT_SRC.length);
    if (!isMappableSource(clientPath)) continue;
    for (const [topicId, entries] of Object.entries(HELP_TOPIC_SOURCES)) {
      if (entries.some((e) => entryCovers(e, clientPath))) topics.add(topicId);
    }
  }
  return topics;
}

/** For each topic id whose Help file changed, the locales it changed in. */
export function changedHelpTopics(
  changedFiles: readonly string[],
): Map<string, Set<string>> {
  const topics = new Map<string, Set<string>>();
  for (const file of changedFiles) {
    const match = HELP_CONTENT.exec(file);
    if (match === null) continue;
    const [, locale, topicId] = match;
    if (locale === undefined || topicId === undefined) continue;
    const locales = topics.get(topicId) ?? new Set<string>();
    locales.add(locale);
    topics.set(topicId, locales);
  }
  return topics;
}

/**
 * The reason given on a `Not needed: <reason>` line inside the body's `## Help` section, or
 * undefined when there is none. HTML comments (the template's hints) are ignored, and the
 * template's own `<reason>` placeholder does not count.
 */
export function helpNotNeededReason(prBody: string): string | undefined {
  const withoutComments = prBody.replace(/<!--[\s\S]*?-->/g, "");
  const section =
    /^##[ \t]+Help[ \t]*\r?$([\s\S]*?)(?=^##[ \t]|(?![\s\S]))/im.exec(
      withoutComments,
    );
  const sectionBody = section?.[1];
  if (sectionBody === undefined) return undefined;
  const line = /^[ \t]*(?:[-*][ \t]+)?Not needed:[ \t]*(.*?)[ \t]*\r?$/im.exec(
    sectionBody,
  );
  const reason = line?.[1];
  if (reason === undefined || reason === "" || /^<[^>]*>$/.test(reason))
    return undefined;
  return reason;
}

/**
 * Problems that keep a pull request from passing the Help check; empty when it passes.
 * A Help topic changed in some locales but not all is always a problem. A topic whose source files
 * changed must change too, unless the body's `## Help` section has a `Not needed: <reason>` line.
 */
export function helpDeclarationProblems(input: {
  changedFiles: readonly string[];
  prBody: string;
}): string[] {
  const changedHelp = changedHelpTopics(input.changedFiles);
  const problems: string[] = [];
  for (const [topicId, locales] of changedHelp) {
    const missing = HELP_LOCALES.filter((l) => !locales.has(l));
    if (missing.length > 0) {
      problems.push(
        `Help topic "${topicId}" changed without its ${missing.join(", ")} version.`,
      );
    }
  }
  if (helpNotNeededReason(input.prBody) !== undefined) return problems;
  for (const topicId of topicsWithChangedSources(input.changedFiles)) {
    if (!changedHelp.has(topicId)) {
      problems.push(
        `Source files explained by Help topic "${topicId}" changed, but the topic did not.`,
      );
    }
  }
  return problems;
}
