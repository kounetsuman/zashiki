/**
 * Which source files describe behaviour that a Help topic explains. A pull request that changes one
 * of these files must update that topic in every locale, or say in its body why the Help still holds.
 * Paths are relative to `packages/client/src/`; tests and stylesheets are never matched.
 * Kept free of imports so the CI script can load it with Node's type stripping.
 */
export const HELP_TOPIC_SOURCES: Readonly<Record<string, readonly RegExp[]>> = {
  "repos-conf": [
    /^ui\/(ReposConfGuide|FirstRunSetupWizard|AddOrgModal|OrgAppearanceEditor)\.tsx$/,
    /^lib\/first-run-wizard\.ts$/,
  ],
  "org-notes": [/^ui\/OrgNotesEditor\.tsx$/],
  keybindings: [
    /^ui\/(useAppKeyboardShortcuts|views|terminal-key-handler)\.ts$/,
  ],
  navigation: [
    /^ui\/NavigationBar\.tsx$/,
    /^ui\/(views|useViewSelection)\.ts$/,
  ],
  "session-list": [
    /^ui\/(CockpitTerminalListView|SessionRow|SessionContextMenu|SessionStateIcons|IdleCockpitTerminalGroup)\.tsx$/,
    /^ui\/(useSessionContextMenu|useRowRename|useSessionListFocus|useConfirmDelete|session-list-model)\.ts$/,
  ],
  notifications: [
    /^ui\/(NotificationView|NotificationSettingsField)\.tsx$/,
    /^ui\/useSeenNotifications\.ts$/,
    /^lib\/(notify|notify-sound|notifications-seen)\.ts$/,
  ],
  explorer: [
    /^ui\/(ExplorerView|ExplorerContextMenu)\.tsx$/,
    /^ui\/(useExplorerContextMenu|useTrashDelete|trash-delete-model)\.ts$/,
  ],
  search: [/^ui\/SearchView\.tsx$/],
  "source-control": [
    /^ui\/(SourceControlView|GitCommitBox|GitFileRow|GitRepoBlock|DiffView)\.tsx$/,
    /^ui\/(source-control-model|useGitStatus|useCommitDraft|useGitCopyFeedback)\.ts$/,
  ],
  session: [
    /^ui\/(TerminalView|TerminalFindBar|TerminalContextMenu|PastePreviewPopover|ClipboardEditModal)\.tsx$/,
    /^ui\/(useTerminalFind|usePastePreview|useClipboardCopy|useTabRename)\.ts$/,
  ],
  viewer: [
    /^viewer\/.+\.ts$/,
    /^ui\/(Viewer|DelimitedTable|HtmlFrame|QuickOpen)\.tsx$/,
    /^ui\/(useViewer|viewer-editor|usePreviewFind|useOpenedFiles)\.ts$/,
  ],
};

const CLIENT_SRC = "packages/client/src/";
const HELP_CONTENT =
  /^packages\/client\/src\/help\/content\/([^/]+)\/\d+-(.+)\.md$/;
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
    for (const [topicId, patterns] of Object.entries(HELP_TOPIC_SOURCES)) {
      if (patterns.some((p) => p.test(clientPath))) topics.add(topicId);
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
 * A topic is satisfied when its Help file changed in every locale. Any topic left unsatisfied
 * is accepted only with a `Not needed: <reason>` line in the body's `## Help` section.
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
  for (const topicId of topicsWithChangedSources(input.changedFiles)) {
    if (!changedHelp.has(topicId)) {
      problems.push(
        `Source files explained by Help topic "${topicId}" changed, but the topic did not.`,
      );
    }
  }
  if (problems.length === 0 || helpNotNeededReason(input.prBody) !== undefined)
    return [];
  return problems;
}
