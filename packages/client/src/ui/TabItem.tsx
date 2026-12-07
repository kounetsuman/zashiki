import type { CockpitTerminalInfo } from "@zashiki/shared";
import type React from "react";
import { useTranslation } from "react-i18next";
import { type Tab, tabKey } from "../tabs/tab-model.js";
import { TAB_ICON } from "./tab-bar-model.js";
import type { TabDrag } from "./useTabDrag.js";
import type { TabRename } from "./useTabRename.js";

export interface TabItemProps {
  tab: Tab;
  active: boolean;
  label: string;
  title: string;
  session: CockpitTerminalInfo | undefined;
  orgColor: string | undefined;
  /** Resolved org display name (alias or identity) for the dot's tooltip/label. */
  orgName: string | undefined;
  /** Whether reordering is enabled (onReorder provided by the caller). */
  reorderable: boolean;
  /** Whether the tab shows a close button. false pins the tab (the Memo tab). */
  closeable?: boolean;
  /**
   * Whether the tab is user-pinned (never set for the implicitly-pinned Memo tab). Shows the pin
   * indicator and hides the close button, so a pinned tab must be unpinned before it can be closed.
   */
  pinned?: boolean;
  /** Unpins the tab when its pin indicator is clicked. */
  onUnpin?(key: string): void;
  /**
   * Shows the unsaved-changes dot (in place of the close button for a non-closeable tab). The dot's
   * slot is always laid out so the label keeps the same room either way; only its visibility
   * follows this flag.
   */
  dirty?: boolean;
  /** Whether the tab's terminal is shown in its own window (dims the tab and marks it). */
  poppedOut?: boolean;
  /** Whether the tab's terminal is switched to and still loading past the moment it should take. */
  loading?: boolean;
  rename: TabRename;
  drag: TabDrag;
  onActivate(key: string): void;
  onClose(key: string): void;
  /** Pre-bound context-menu opener, or undefined when the tab has no menu. */
  onContextMenu?: (e: React.MouseEvent) => void;
  /** Ref to the tab's root element; wired for the active tab so the bar can scroll it into view. */
  rootRef?: React.Ref<HTMLDivElement>;
}

/** A single tab: org dot, icon + label (or inline rename input), and close button. */
export function TabItem({
  tab,
  active,
  label,
  title,
  session,
  orgColor,
  orgName,
  reorderable,
  closeable = true,
  pinned = false,
  onUnpin,
  dirty = false,
  poppedOut = false,
  loading = false,
  rename,
  drag,
  onActivate,
  onClose,
  onContextMenu,
  rootRef,
}: TabItemProps) {
  const { t } = useTranslation();
  const key = tabKey(tab);
  const isEditing = rename.editingKey === key;
  const renamable = session !== undefined && rename.isRenamable(session);
  const draggable = reorderable && !isEditing && closeable;
  const dragging = drag.dragKey === key;
  const dropTarget =
    drag.dragKey !== null && drag.dragKey !== key && drag.dragOverKey === key;

  const startEdit = (): void => {
    if (!renamable || session === undefined) return;
    rename.startEdit(key, session, label);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: DnD drop target for tab reordering (interaction is on the role="tab" button; keyboard reordering is handled separately)
    <div
      ref={rootRef}
      className={`tab${active ? " tab-active" : ""}${
        dragging ? " tab-dragging" : ""
      }${dropTarget ? " tab-drag-over" : ""}${isEditing ? " tab-editing" : ""}${
        poppedOut ? " tab-popped-out" : ""
      }`}
      style={
        active && orgColor !== undefined
          ? { borderTopColor: orgColor }
          : undefined
      }
      draggable={draggable}
      onDragStart={draggable ? (e) => drag.onDragStart(key, e) : undefined}
      onDragEnter={draggable ? (e) => drag.markDropTarget(key, e) : undefined}
      onDragOver={draggable ? (e) => drag.markDropTarget(key, e) : undefined}
      onDragLeave={draggable ? () => drag.onDragLeave(key) : undefined}
      onDrop={draggable ? (e) => drag.onDrop(key, e) : undefined}
      onDragEnd={draggable ? (e) => drag.onDragEnd(key, e) : undefined}
      onContextMenu={onContextMenu}
    >
      {pinned && (
        <button
          type="button"
          className="tab-pin"
          aria-label={t("tabBar.unpinTab", { label })}
          title={t("common.unpinTab")}
          onClick={(e) => {
            e.stopPropagation();
            onUnpin?.(key);
          }}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            keep
          </span>
        </button>
      )}
      {session !== undefined && (
        <span
          className="tab-org-dot"
          role="img"
          style={{ backgroundColor: orgColor }}
          title={orgName ?? session.org}
          aria-label={`org: ${orgName ?? session.org}`}
        />
      )}
      {isEditing ? (
        <input
          ref={rename.inputRef}
          className="tab-title-input"
          aria-label={t("tabBar.editTitleLabel")}
          maxLength={200}
          value={rename.draft}
          onChange={(e) => rename.setDraft(e.target.value)}
          onBlur={rename.commit}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              rename.commit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              rename.cancel();
            }
          }}
        />
      ) : (
        <button
          type="button"
          role="tab"
          className="tab-main"
          aria-selected={active}
          title={title}
          onClick={() => onActivate(key)}
          onDoubleClick={startEdit}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            {TAB_ICON[tab.kind]}
          </span>
          {loading && (
            <span
              className="tab-loading"
              role="status"
              aria-label={t("tabBar.loading")}
            />
          )}
          <span className="tab-label">{label}</span>
        </button>
      )}
      {poppedOut && (
        <span
          className="material-symbols-outlined tab-popped-out-mark"
          role="img"
          aria-label={t("popOut.inOwnWindow")}
          title={t("popOut.inOwnWindow")}
        >
          open_in_new
        </span>
      )}
      {closeable && !pinned ? (
        <button
          type="button"
          className="tab-close"
          aria-label={t("tabBar.closeTab", { label })}
          title={t("tabBar.closeTabTitle")}
          onClick={(e) => {
            e.stopPropagation();
            onClose(key);
          }}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            close
          </span>
        </button>
      ) : (
        <span
          className={`tab-dirty${dirty ? "" : " tab-dirty-hidden"}`}
          aria-hidden="true"
        />
      )}
    </div>
  );
}
