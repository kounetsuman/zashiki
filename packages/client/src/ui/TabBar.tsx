import {
  type CockpitTerminalInfo,
  canRestartCockpitTerminal,
  resolveOrgColor,
  resolveOrgName,
} from "@zashiki/shared";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { TitleMap } from "../lib/conversation-title.js";
import type { ScreenPoint } from "../lib/pop-out.js";
import { MEMO_TAB_KEY, type Tab, tabKey } from "../tabs/tab-model.js";
import { TabContextMenu } from "./TabContextMenu.js";
import { TabItem } from "./TabItem.js";
import { tabLabel } from "./tab-bar-model.js";
import { useTabContextMenu } from "./useTabContextMenu.js";
import { useTabDrag } from "./useTabDrag.js";
import { useTabRename } from "./useTabRename.js";

export interface TabBarProps {
  tabs: readonly Tab[];
  /** Composite key of the active tab (`kind:id`). null if none. */
  activeKey: string | null;
  /** Session list used to resolve titles (for session tabs). */
  cockpitTerminals: CockpitTerminalInfo[];
  /** Used to resolve manually edited titles. Resolves for all tabs. */
  conversationTitles: TitleMap;
  /** org -> display color (explicit color from repos.conf). Unspecified orgs fall back to auto coloring. */
  orgColors?: Record<string, string>;
  /** org -> display alias (from repos.conf). Unspecified orgs are shown by their identity. */
  orgAliases?: Record<string, string>;
  /** Whether the pinned Memo tab has unsaved edits (drives its dirty dot). */
  memoDirty?: boolean;
  /** Keys of user-pinned tabs. Pinned tabs render in the fixed left strip. The Memo tab is always pinned. */
  pinnedKeys?: ReadonlySet<string>;
  onActivate(key: string): void;
  onClose(key: string): void;
  /** Closes every open tab. The "close all" menu item is hidden when unspecified. */
  onCloseAll?(): void;
  /** Pins a tab into the fixed left strip. The pin menu item is hidden when unspecified. */
  onPin?(key: string): void;
  /** Unpins a tab. Unpin is disabled when unspecified. */
  onUnpin?(key: string): void;
  /** Commits a double-click rename on a session tab. Commits with cockpitTerminalId + name. Rename is disabled when unspecified. */
  onRename?(cockpitTerminalId: string, name: string, title: string): void;
  /** Reordering via drag & drop. Moves fromKey to the position of toKey. Reordering is disabled when unspecified. */
  onReorder?(fromKey: string, toKey: string): void;
  /**
   * Right-clicking a session tab duplicates it into a new independent cockpit terminal (forks the
   * Claude session). The duplicate menu item is hidden when unspecified.
   */
  onDuplicate?(cockpitTerminalId: string): void;
  onRestart?(cockpitTerminalId: string): void;
  /**
   * Right-clicking a session tab copies the Claude Code session id (`sid`) verbatim.
   * The copy menu item is hidden when unspecified.
   */
  onCopySessionId?(cockpitTerminalId: string): void;
  /** Reveal a viewer tab's file in the OS file manager. Menu item hidden when unspecified. */
  onRevealFile?(repoPath: string, relPath: string): void;
  /** Copy a viewer tab's absolute path. Menu item hidden when unspecified. */
  onCopyFilePath?(repoPath: string, relPath: string): void;
  /** Commits an inline rename of a viewer tab's file. Rename is disabled when unspecified. */
  onRenameFile?(repoPath: string, relPath: string, newName: string): void;
  /** Cockpit Terminals shown in their own window; their tabs stay, dimmed and marked. */
  poppedOutIds?: ReadonlySet<string>;
  /**
   * Shows a session tab's terminal in its own window, from the tab menu or by letting the tab go
   * outside the window (`at` is where). Both are hidden when unspecified.
   */
  onPopOut?(cockpitTerminalId: string, at: ScreenPoint | null): void;
  /** The Cockpit Terminal switched to whose live screen is taking longer than a moment. */
  loadingCockpitTerminalId?: string | null;
}

/**
 * Unified tab strip at the top of the main area. Shows open cockpit terminals/viewers
 * as side-by-side tabs; click to switch and the close button to close (does not kill the session).
 * org membership is shown by the leading color dot (no text). Session tabs
 * support inline rename on double-click (same commitTitle path as the conversation header).
 * The tab kind is distinguished by its icon. Renders nothing when empty (the caller shows the empty state).
 */
export function TabBar({
  tabs,
  activeKey,
  cockpitTerminals,
  conversationTitles,
  orgColors = {},
  orgAliases = {},
  memoDirty = false,
  pinnedKeys,
  onActivate,
  onClose,
  onCloseAll,
  onPin,
  onUnpin,
  onRename,
  onReorder,
  onDuplicate,
  onRestart,
  onCopySessionId,
  onRevealFile,
  onCopyFilePath,
  onRenameFile,
  poppedOutIds,
  onPopOut,
  loadingCockpitTerminalId = null,
}: TabBarProps) {
  const { t } = useTranslation();
  const rename = useTabRename(tabs, cockpitTerminals, onRename, onRenameFile);
  const sessionIdOfKey = (key: string): string | null => {
    const tab = tabs.find((x) => tabKey(x) === key);
    return tab?.kind === "session" ? tab.id : null;
  };
  const drag = useTabDrag(
    onReorder,
    onPopOut === undefined
      ? undefined
      : (key, at) => {
          const id = sessionIdOfKey(key);
          if (id !== null) onPopOut(id, at);
        },
  );
  // Restart only renders for a terminal with no claude in it, so it is counted per tab — the same rule
  // the SESSION LIST applies to its rows, so the two surfaces place their menus alike.
  const sessionMenuItems = (tab: Tab): number => {
    const target =
      tab.kind === "session"
        ? cockpitTerminals.find((s) => s.cockpitTerminalId === tab.id)
        : undefined;
    return (
      (onDuplicate !== undefined ? 1 : 0) +
      (onRestart !== undefined &&
      target !== undefined &&
      canRestartCockpitTerminal(target)
        ? 1
        : 0) +
      (onCopySessionId !== undefined ? 1 : 0) +
      (onPopOut !== undefined ? 1 : 0)
    );
  };
  const viewerMenuItems =
    (onRevealFile !== undefined ? 1 : 0) +
    (onCopyFilePath !== undefined ? 1 : 0) +
    (onRenameFile !== undefined ? 1 : 0);
  const pinMenuItems = onPin !== undefined || onUnpin !== undefined ? 1 : 0;
  const contextMenu = useTabContextMenu({
    base: 1 + (onCloseAll !== undefined ? 1 : 0) + pinMenuItems,
    session: sessionMenuItems,
    viewer: viewerMenuItems,
  });

  // Scroll the tab into view the moment it becomes active (ref fires on attach).
  const scrollActiveIntoView = useCallback((node: HTMLDivElement | null) => {
    node?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, []);

  if (tabs.length === 0) return null;

  // Draw the active tab's org color as a full-width line under the whole tab bar
  // (the boundary with the CockpitTerminal), so its org membership reads across the
  // entire width — not just under that one tab.
  const activeTab = tabs.find((tab) => tabKey(tab) === activeKey);
  const activeSession =
    activeTab?.kind === "session"
      ? cockpitTerminals.find((x) => x.cockpitTerminalId === activeTab.id)
      : undefined;
  const activeOrgColor =
    activeSession !== undefined
      ? resolveOrgColor(activeSession.org, orgColors)
      : undefined;

  const isPinnedKey = (key: string): boolean =>
    key === MEMO_TAB_KEY || pinnedKeys?.has(key) === true;

  const renderTab = (tab: Tab) => {
    const key = tabKey(tab);
    const { label, title } = tabLabel(
      tab,
      cockpitTerminals,
      conversationTitles,
    );
    const session =
      tab.kind === "session"
        ? cockpitTerminals.find((x) => x.cockpitTerminalId === tab.id)
        : undefined;
    const orgColor =
      session !== undefined
        ? resolveOrgColor(session.org, orgColors)
        : undefined;
    const orgName =
      session !== undefined
        ? resolveOrgName(session.org, orgAliases)
        : undefined;
    const isMemo = tab.kind === "memo";
    return (
      <TabItem
        key={key}
        rootRef={key === activeKey ? scrollActiveIntoView : undefined}
        tab={tab}
        active={key === activeKey}
        label={label}
        title={title}
        session={session}
        orgColor={orgColor}
        orgName={orgName}
        reorderable={onReorder !== undefined}
        closeable={!isMemo}
        pinned={!isMemo && isPinnedKey(key)}
        onUnpin={onUnpin}
        dirty={isMemo && memoDirty}
        poppedOut={tab.kind === "session" && poppedOutIds?.has(tab.id) === true}
        loading={tab.kind === "session" && tab.id === loadingCockpitTerminalId}
        rename={rename}
        drag={drag}
        onActivate={onActivate}
        onClose={onClose}
        onContextMenu={(e) => contextMenu.openMenu(tab, e, isPinnedKey(key))}
      />
    );
  };

  const pinnedTabs = tabs.filter((tab) => isPinnedKey(tabKey(tab)));
  const scrollTabs = tabs.filter((tab) => !isPinnedKey(tabKey(tab)));

  return (
    <div
      className="tab-bar"
      role="tablist"
      aria-label={t("tabBar.ariaLabel")}
      style={
        activeOrgColor !== undefined
          ? { borderBottomColor: activeOrgColor }
          : undefined
      }
    >
      {pinnedTabs.length > 0 && (
        <div
          className={`tab-strip tab-strip-pinned${
            scrollTabs.length === 0 ? " tab-strip-pinned-only" : ""
          }`}
        >
          {pinnedTabs.map(renderTab)}
        </div>
      )}
      <div className="tab-strip tab-strip-scroll">
        {scrollTabs.map(renderTab)}
      </div>
      {contextMenu.menu !== null && (
        <TabContextMenu
          menu={contextMenu.menu}
          cockpitTerminals={cockpitTerminals}
          closeMenu={contextMenu.closeMenu}
          onClose={onClose}
          onCloseAll={onCloseAll}
          onPin={onPin}
          onUnpin={onUnpin}
          onDuplicate={onDuplicate}
          onRestart={onRestart}
          onCopySessionId={onCopySessionId}
          onPopOut={
            onPopOut === undefined ? undefined : (id) => onPopOut(id, null)
          }
          onReveal={
            onRevealFile === undefined
              ? undefined
              : (f) => onRevealFile(f.repoPath, f.relPath)
          }
          onCopyPath={
            onCopyFilePath === undefined
              ? undefined
              : (f) => onCopyFilePath(f.repoPath, f.relPath)
          }
          onRename={
            onRenameFile === undefined
              ? undefined
              : (key, f) =>
                  rename.startFileEdit(
                    key,
                    f.repoPath,
                    f.relPath,
                    f.relPath.split("/").pop() ?? f.relPath,
                  )
          }
        />
      )}
    </div>
  );
}
