import {
  type CockpitTerminalInfo,
  canRestartCockpitTerminal,
  type LaunchPreset,
  resolveOrgColor,
  resolveOrgName,
} from "@zashiki/shared";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TitleMap } from "../lib/conversation-title.js";
import { Collapsible } from "./Collapsible.js";
import { useNewlyListed } from "./motion.js";
import { ReposConfGuide } from "./ReposConfGuide.js";
import { SessionContextMenu } from "./SessionContextMenu.js";
import { ClosingCockpitTerminalRow, SessionRow } from "./SessionRow.js";
import {
  applyRowOrder,
  displayOrgs,
  focusKey,
  reconcileOrgOrder,
  reorderOrgs,
  reorderRowsWithinOrg,
} from "./session-list-model.js";
import { placeGoneRows, withGoneRowOrgs } from "./trash-delete-model.js";
import { useClosingRows } from "./useClosingRows.js";
import { useConfirmClose } from "./useConfirmClose.js";
import { useRowRename } from "./useRowRename.js";
import { useScrollEdges } from "./useScrollEdges.js";
import { useSessionContextMenu } from "./useSessionContextMenu.js";
import { useSessionListFocus } from "./useSessionListFocus.js";
import { useTrashDelete } from "./useTrashDelete.js";
import { ViewHeader } from "./ViewHeader.js";

export interface CockpitTerminalListViewProps {
  cockpitTerminals: CockpitTerminalInfo[];
  /** All orgs from repos.conf + detected orgs (in display order; not removed even at (0)). */
  orgs: string[];
  /** org name -> display color (as noted in repos.conf). Unspecified orgs use the default color (white). */
  orgColors?: Record<string, string>;
  /** org name -> display alias (as noted in repos.conf). Unspecified orgs are shown by their identity. */
  orgAliases?: Record<string, string>;
  selectedCockpitTerminalId: string | null;
  onSelect(cockpitTerminalId: string): void;
  onNew(org: string): void;
  onClose(cockpitTerminalId: string): void;
  /** Open the "add org" modal (the header + button). Omit to hide the button. */
  onAddOrg?(): void;
  /**
   * Move focus to the terminal on a row double-click/Enter. Also called when double-clicking
   * the currently shown row (onSelect is not re-sent, but focus is returned to the terminal).
   */
  onFocusTerminal?(): void;
  /**
   * Manually edited titles from the conversation header (cockpitTerminalId -> title). Reflected in the
   * row display so header renames are mirrored into SESSION LIST immediately. Defaults to empty.
   */
  conversationTitles?: TitleMap;
  /**
   * Whether the control WS is connected (default true). When disconnected, the repos.conf
   * guidance is not shown (it would be misleading if the 0-org state is actually caused by the disconnect).
   */
  connected?: boolean;
  /**
   * Duplicate the target session into a new independent cockpit terminal (forks the Claude session).
   * If omitted, the item is not shown in the row menu.
   */
  onDuplicate?(cockpitTerminalId: string): void;
  onRestart?(cockpitTerminalId: string): void;
  /** Start a session in the org with extra `claude` options. If omitted, the item is not shown in the org menu. */
  onNewWithOptions?(org: string, claudeArgs: string[]): void;
  /**
   * Restart the terminal with extra `claude` options, ending a running claude first. If omitted, the item
   * is not shown in the row menu.
   */
  onRestartWithOptions?(cockpitTerminalId: string, claudeArgs: string[]): void;
  /** Saved options offered in the "with options" form. */
  launchPresets?: readonly LaunchPreset[];
  /** Saves a new preset from the "with options" form. Omit to leave out "Save as preset". */
  onSaveLaunchPreset?(preset: LaunchPreset): void;
  /**
   * Copy the target session's Claude Code session id (`sid`) to the clipboard verbatim.
   * If omitted, the item is not shown in the row menu.
   */
  onCopySessionId?(cockpitTerminalId: string): void;
  /**
   * Inline-rename a row's title via the right-click "Rename" and commit it. Passes cockpitTerminalId + name +
   * value through the same commitTitle path as tab renaming. If omitted, Rename is not shown in the
   * row menu. Non-UUID windows (unbound/plain-shell) cannot be renamed since commitTitle is a no-op.
   */
  onRename?(cockpitTerminalId: string, name: string, title: string): void;
  /**
   * Persist a new org display order after an org-header drag-and-drop (the full order is sent). Omit to
   * disable reordering (headers are then not draggable).
   */
  onReorderOrgs?(orgs: string[]): void;
  /**
   * Persist a new session-row order after a within-org row drag (the full flat list of cockpit terminal
   * ids is sent). Omit to disable row reordering (rows are then not draggable).
   */
  onReorderRows?(order: string[]): void;
  /** Cockpit Terminals shown in their own window; their rows carry a mark. */
  poppedOutIds?: ReadonlySet<string>;
  /** Cockpit Terminals with a background task that looks stalled; their shell chip warns. */
  stalledShellIds?: ReadonlySet<string>;
}

/**
 * Session list view. Collapsible org groups + state-icon rows.
 * ↑↓ moves flatly across org header rows and their child rows (a collapsed org skips only its
 * child rows), and Enter toggles collapse on an org header or switches the terminal on a session
 * row. Double-click also switches. New/close are handled via the right-click menu (org area -> new,
 * row -> Delete closes immediately), the row trash button (a second click confirms) plus keybindings (Ctrl-N/X). Ctrl-X goes through an inline
 * confirmation that does not depend on the native dialog.
 */
export function CockpitTerminalListView({
  cockpitTerminals,
  orgs,
  orgColors = {},
  orgAliases = {},
  selectedCockpitTerminalId,
  onSelect,
  onNew,
  onClose,
  onAddOrg,
  onFocusTerminal,
  conversationTitles = {},
  connected = true,
  onDuplicate,
  onRestart,
  onNewWithOptions,
  onRestartWithOptions,
  launchPresets,
  onSaveLaunchPreset,
  onCopySessionId,
  onRename,
  onReorderOrgs,
  onReorderRows,
  poppedOutIds,
  stalledShellIds,
}: CockpitTerminalListViewProps) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const { moreAbove, moreBelow } = useScrollEdges(scrollRef, contentRef);
  const [dragOrg, setDragOrg] = useState<string | null>(null);
  const [dropOrg, setDropOrg] = useState<string | null>(null);
  // Keep the just-dragged order on screen (the server round-trip, and orgs it cannot persist, would
  // otherwise snap the list back); reconcileOrgOrder drops it once the org set actually changes.
  const [optimisticOrder, setOptimisticOrder] = useState<string[] | null>(null);
  const trash = useTrashDelete(cockpitTerminals, onClose);
  const [dragRow, setDragRow] = useState<CockpitTerminalInfo | null>(null);
  const [dropRow, setDropRow] = useState<string | null>(null);
  const [optimisticRowOrder, setOptimisticRowOrder] = useState<string[] | null>(
    null,
  );
  const displayTerminals = applyRowOrder(cockpitTerminals, optimisticRowOrder);
  const closingRows = useClosingRows(displayTerminals);
  const orgList = reconcileOrgOrder(
    optimisticOrder,
    withGoneRowOrgs(displayOrgs(orgs, cockpitTerminals), closingRows),
  );
  // The server sends the org names and the rows together, so either one means the list has come in.
  const justOpened = useNewlyListed(
    displayTerminals.map((s) => s.cockpitTerminalId),
    orgs.length > 0 || displayTerminals.length > 0,
  );

  const dropOnOrg = (target: string): void => {
    if (dragOrg !== null && dragOrg !== target && onReorderOrgs !== undefined) {
      const next = reorderOrgs(orgList, dragOrg, target);
      setOptimisticOrder(next);
      onReorderOrgs(next);
    }
    setDragOrg(null);
    setDropOrg(null);
  };

  const dropOnRow = (target: CockpitTerminalInfo): void => {
    if (
      dragRow !== null &&
      dragRow.org === target.org &&
      dragRow.cockpitTerminalId !== target.cockpitTerminalId &&
      onReorderRows !== undefined
    ) {
      const next = reorderRowsWithinOrg(
        displayTerminals,
        dragRow.cockpitTerminalId,
        target.cockpitTerminalId,
      );
      setOptimisticRowOrder(next);
      onReorderRows(next);
    }
    setDragRow(null);
    setDropRow(null);
  };

  // Height budget for keeping the menu on screen: Delete + (when provided) Rename + Duplicate +
  // Restart with options + Restart + Copy session id. Restart only renders for a terminal with no claude
  // in it, so it is counted per row; confirming replaces the menu with two rows rather than adding to
  // it, which is shorter than what is budgeted here.
  const rowItemCount = (s: CockpitTerminalInfo): number =>
    1 +
    (onRename !== undefined ? 1 : 0) +
    (onDuplicate !== undefined ? 1 : 0) +
    (onRestartWithOptions !== undefined ? 1 : 0) +
    (onRestart !== undefined && canRestartCockpitTerminal(s) ? 1 : 0) +
    (onCopySessionId !== undefined ? 1 : 0);
  const orgItemCount = onNewWithOptions !== undefined ? 2 : 1;
  const { menu, openOrgMenu, openRowMenu, closeMenu } = useSessionContextMenu(
    rowItemCount,
    orgItemCount,
  );
  const rename = useRowRename(cockpitTerminals, conversationTitles, onRename);
  const { confirmingClose, requestClose, confirmClose, cancelClose } =
    useConfirmClose(cockpitTerminals, onClose);
  const { focused, setFocused, focusedRef, visibleKeys, moveFocus } =
    useSessionListFocus(
      orgList,
      displayTerminals,
      collapsed,
      selectedCockpitTerminalId,
    );

  const toggleOrg = (org: string): void => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(org)) next.delete(org);
      else next.add(org);
      return next;
    });
  };

  const selected =
    cockpitTerminals.find(
      (s) => s.cockpitTerminalId === selectedCockpitTerminalId,
    ) ?? null;

  // Terminal switch (double-click/Enter). Once committed, collapse the focus ring (delegated to the selection highlight).
  // Re-selecting the currently shown row is idempotent, but onSelect is not called to avoid side effects
  // (re-attach, etc.); focus is still returned to the terminal (ending the wrong behavior where the list stays active).
  const closeUnlessDeleting = (cockpitTerminalId: string): void => {
    if (trash.trashState(cockpitTerminalId) !== "deleting")
      onClose(cockpitTerminalId);
  };

  const select = (cockpitTerminalId: string): void => {
    if (trash.trashState(cockpitTerminalId) === "deleting") return;
    setFocused(null);
    if (cockpitTerminalId !== selectedCockpitTerminalId)
      onSelect(cockpitTerminalId);
    onFocusTerminal?.();
  };

  // A single click on a row just applies the focus ring (expansion is via double-click/Enter).
  // Re-clicking the already selected (shown) row is meaningless, so it's a no-op (focus doesn't move either).
  const focusRow = (cockpitTerminalId: string): void => {
    if (cockpitTerminalId === selectedCockpitTerminalId) return;
    setFocused({ kind: "row", cockpitTerminalId });
  };

  const handleKeyDown = (e: React.KeyboardEvent): void => {
    // While inline-renaming, stop the list keybindings (↑↓, Enter, Ctrl-N/X)
    // (don't hijack the input's key handling; commit/cancel are handled on the input side).
    if (rename.renaming !== null) return;
    if (e.metaKey || e.altKey) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      moveFocus(1);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      moveFocus(-1);
      return;
    }
    if (e.key === "Enter") {
      // Don't use the Enter that confirms IME conversion for selection (same convention as the git view's ⌘Enter).
      if (e.nativeEvent.isComposing) return;
      // Enter on a row's trash button presses that button; it must not open the focused row.
      if (
        e.target instanceof Element &&
        e.target.closest(".session-row-close") !== null
      )
        return;
      if (focused !== null && visibleKeys.includes(focusKey(focused))) {
        // An org header toggles collapse; a session row opens the terminal. On an org header,
        // the native button's Enter also fires onClick. When the real DOM focus is on that button
        // (e.target != aside), delegate to the native click to avoid a double toggle (open then close immediately).
        // Since the toggle is a flip operation, a double call is fatal. Row select is idempotent, so it's handled together as before.
        if (focused.kind === "org") {
          if (e.target === e.currentTarget) {
            e.preventDefault();
            toggleOrg(focused.org);
          }
        } else {
          e.preventDefault();
          select(focused.cockpitTerminalId);
        }
      }
      return;
    }
    if (!e.ctrlKey) return;
    if (e.key === "n") {
      e.preventDefault();
      const org = selected?.org ?? orgList[0];
      if (org !== undefined) onNew(org);
    } else if (e.key === "x") {
      e.preventDefault();
      if (
        selected &&
        trash.trashState(selected.cockpitTerminalId) !== "deleting"
      )
        requestClose(selected.cockpitTerminalId);
    }
  };

  return (
    <aside
      className="session-list"
      aria-label={t("sessionList.ariaLabel")}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: receiver for the keybindings (Ctrl-N/X) when the view is focused
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <ViewHeader title="SESSION LIST">
        <div className="view-header-actions">
          {onAddOrg !== undefined && (
            <button
              type="button"
              className="session-list-add"
              aria-label={t("sessionList.addOrg")}
              title={t("sessionList.addOrg")}
              onClick={onAddOrg}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                add
              </span>
            </button>
          )}
        </div>
      </ViewHeader>
      {/* Like other views, keep the header fixed and let the inner container handle scrolling. */}
      <div
        className="session-list-scroll-frame"
        data-more-above={moreAbove || undefined}
        data-more-below={moreBelow || undefined}
      >
        <div
          className="session-list-scroll scrollbar-persistent"
          ref={scrollRef}
        >
          <div className="session-list-content" ref={contentRef}>
            {connected && orgList.length === 0 && <ReposConfGuide />}
            {orgList.map((org) => {
              const orgSessions = displayTerminals.filter((s) => s.org === org);
              const isCollapsed = collapsed.has(org);
              return (
                // biome-ignore lint/a11y/noStaticElementInteractions: right-click menu for the org area (keyboard is covered by Ctrl-N)
                <section
                  key={org}
                  className={`session-org${
                    dropOrg === org ? " session-org-drop" : ""
                  }`}
                  onContextMenu={openOrgMenu(org)}
                  onDragOver={(e) => {
                    if (dragOrg !== null && dragOrg !== org) {
                      e.preventDefault();
                      setDropOrg(org);
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    dropOnOrg(org);
                  }}
                >
                  {/* biome-ignore lint/a11y/noStaticElementInteractions: drag handle for reordering; keyboard reorder is a separate follow-up */}
                  <div
                    className="session-org-header"
                    draggable={onReorderOrgs !== undefined}
                    onDragStart={(e) => {
                      setDragOrg(org);
                      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
                    }}
                    onDragEnd={() => {
                      setDragOrg(null);
                      setDropOrg(null);
                    }}
                  >
                    <button
                      type="button"
                      ref={
                        focused?.kind === "org" && focused.org === org
                          ? focusedRef
                          : undefined
                      }
                      className={`session-org-toggle${
                        focused?.kind === "org" && focused.org === org
                          ? " session-org-focused"
                          : ""
                      }`}
                      style={{ color: resolveOrgColor(org, orgColors) }}
                      aria-expanded={!isCollapsed}
                      onClick={() => {
                        setFocused({ kind: "org", org });
                        toggleOrg(org);
                      }}
                      title={t("sessionList.orgToggleTitle", { org })}
                    >
                      <span
                        className="view-arrow material-symbols-outlined"
                        aria-hidden="true"
                      >
                        {isCollapsed ? "chevron_right" : "expand_more"}
                      </span>{" "}
                      <span className="session-org-label">
                        {resolveOrgName(org, orgAliases)} ({orgSessions.length})
                      </span>
                    </button>
                    <button
                      type="button"
                      className="session-org-new"
                      aria-label={t("sessionList.newSessionInOrg", { org })}
                      title={t("sessionList.newSessionInOrg", { org })}
                      onClick={(e) => {
                        e.stopPropagation();
                        onNew(org);
                      }}
                    >
                      <span
                        className="material-symbols-outlined"
                        aria-hidden="true"
                      >
                        add
                      </span>
                    </button>
                  </div>
                  <Collapsible open={!isCollapsed}>
                    {placeGoneRows(
                      orgSessions,
                      closingRows.filter((g) => g.org === org),
                    ).map((item) => {
                      if (item.kind === "gone")
                        return (
                          <ClosingCockpitTerminalRow
                            key={`gone:${item.cockpitTerminalId}`}
                            cockpitTerminal={item.cockpitTerminal}
                            conversationTitles={conversationTitles}
                          />
                        );
                      const s = item.session;
                      return (
                        <Collapsible
                          key={s.cockpitTerminalId}
                          open
                          appear={justOpened.has(s.cockpitTerminalId)}
                        >
                          <SessionRow
                            session={s}
                            orgColors={orgColors}
                            conversationTitles={conversationTitles}
                            selectedCockpitTerminalId={
                              selectedCockpitTerminalId
                            }
                            poppedOut={
                              poppedOutIds?.has(s.cockpitTerminalId) === true
                            }
                            shellStalled={
                              stalledShellIds?.has(s.cockpitTerminalId) === true
                            }
                            isFocused={
                              focused?.kind === "row" &&
                              focused.cockpitTerminalId === s.cockpitTerminalId
                            }
                            focusedRef={focusedRef}
                            isRenaming={
                              rename.renaming?.cockpitTerminalId ===
                              s.cockpitTerminalId
                            }
                            renameDraft={rename.renameDraft}
                            renameInputRef={rename.renameInputRef}
                            confirming={
                              confirmingClose === s.cockpitTerminalId &&
                              trash.trashState(s.cockpitTerminalId) !==
                                "deleting"
                            }
                            onContextMenu={openRowMenu(s)}
                            onSetRenameDraft={rename.setRenameDraft}
                            onCommitRename={rename.commitRename}
                            onCancelRename={rename.cancelRename}
                            onFocusRow={focusRow}
                            onSelect={select}
                            trashState={trash.trashState(s.cockpitTerminalId)}
                            onTrash={trash.pressTrash}
                            onConfirmClose={confirmClose}
                            onCancelConfirm={cancelClose}
                            draggable={
                              onReorderRows !== undefined &&
                              trash.trashState(s.cockpitTerminalId) !==
                                "deleting"
                            }
                            isDropTarget={dropRow === s.cockpitTerminalId}
                            onRowDragStart={() => setDragRow(s)}
                            onRowDragOver={(e) => {
                              if (
                                dragRow !== null &&
                                dragRow.org === s.org &&
                                dragRow.cockpitTerminalId !==
                                  s.cockpitTerminalId
                              ) {
                                e.preventDefault();
                                e.stopPropagation();
                                setDropRow(s.cockpitTerminalId);
                              }
                            }}
                            onRowDrop={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              dropOnRow(s);
                            }}
                            onRowDragEnd={() => {
                              setDragRow(null);
                              setDropRow(null);
                            }}
                          />
                        </Collapsible>
                      );
                    })}
                  </Collapsible>
                </section>
              );
            })}
          </div>
        </div>
      </div>
      {menu !== null && (
        <SessionContextMenu
          menu={menu}
          cockpitTerminals={cockpitTerminals}
          orgAliases={orgAliases}
          onNew={onNew}
          onNewWithOptions={onNewWithOptions}
          onClose={closeUnlessDeleting}
          isRenamable={rename.isRenamable}
          startRename={rename.startRename}
          closeMenu={closeMenu}
          onRename={onRename}
          onDuplicate={onDuplicate}
          onRestart={onRestart}
          onRestartWithOptions={onRestartWithOptions}
          launchPresets={launchPresets}
          onSaveLaunchPreset={onSaveLaunchPreset}
          onCopySessionId={onCopySessionId}
        />
      )}
    </aside>
  );
}
