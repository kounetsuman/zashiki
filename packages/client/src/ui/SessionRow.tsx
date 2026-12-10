import { type CockpitTerminalInfo, resolveOrgColor } from "@zashiki/shared";
import type React from "react";
import { useTranslation } from "react-i18next";
import {
  effectiveCustomTitle,
  resolveTitle,
  type TitleMap,
} from "../lib/conversation-title.js";
import { MOTION_STYLE } from "./motion.js";
import { ActivityChips, StateIcon } from "./SessionStateIcons.js";
import { StartupLine } from "./StartupProgress.js";
import { isFresh } from "./session-list-model.js";
import { ARMED_TRASH_CLASS, type TrashState } from "./useTrashDelete.js";

export interface SessionRowProps {
  session: CockpitTerminalInfo;
  orgColors: Record<string, string>;
  conversationTitles: TitleMap;
  selectedCockpitTerminalId: string | null;
  /** Whether the terminal is shown in its own window (marks the row). */
  poppedOut?: boolean;
  /** One of its background tasks looks stalled (the shell chip warns). */
  shellStalled?: boolean;
  isFocused: boolean;
  focusedRef: React.RefObject<HTMLButtonElement | null>;
  isRenaming: boolean;
  renameDraft: string;
  renameInputRef: React.RefObject<HTMLInputElement | null>;
  confirming: boolean;
  onContextMenu(e: React.MouseEvent): void;
  onSetRenameDraft(value: string): void;
  onCommitRename(): void;
  onCancelRename(): void;
  onFocusRow(cockpitTerminalId: string): void;
  onSelect(cockpitTerminalId: string): void;
  trashState: TrashState;
  onTrash(cockpitTerminalId: string): void;
  onConfirmClose(cockpitTerminalId: string): void;
  onCancelConfirm(): void;
  /** Whether this row is a drag source for within-org reordering. Omit/false to disable row dragging. */
  draggable?: boolean;
  /** Whether a dragged row is currently hovering this row (shows the insertion indicator). */
  isDropTarget?: boolean;
  onRowDragStart?(): void;
  onRowDragOver?(e: React.DragEvent): void;
  onRowDrop?(e: React.DragEvent): void;
  onRowDragEnd?(): void;
}

/** A single session row: state glyph, title (or inline rename input), close button, and inline close confirm. */
export function SessionRow({
  session: s,
  orgColors,
  conversationTitles,
  selectedCockpitTerminalId,
  poppedOut = false,
  shellStalled = false,
  isFocused,
  focusedRef,
  isRenaming,
  renameDraft,
  renameInputRef,
  confirming,
  onContextMenu,
  onSetRenameDraft,
  onCommitRename,
  onCancelRename,
  onFocusRow,
  onSelect,
  trashState,
  onTrash,
  onConfirmClose,
  onCancelConfirm,
  draggable,
  isDropTarget,
  onRowDragStart,
  onRowDragOver,
  onRowDrop,
  onRowDragEnd,
}: SessionRowProps) {
  const { t } = useTranslation();
  // Prefer the manual title (header rename); fall back to the automatic title if none.
  const custom = effectiveCustomTitle(conversationTitles, s);
  const summaryTitle = custom ?? s.title;
  // Visible label. Falls back to the window name (= org name for owned cockpit terminals) via resolveTitle,
  // the same fallback the tab uses, so an unresolved title (e.g. right after resume, before the
  // summary is computed) shows the org name rather than a blank row.
  const displayTitle = resolveTitle(custom, s);
  const fresh = isFresh(s, custom);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: right-click menu + drag handle for reordering (keyboard is covered by Ctrl-X)
    <div
      className={`session-row${isDropTarget ? " session-row-drop" : ""}${
        trashState === "deleting" ? " session-row-deleting" : ""
      }`}
      aria-busy={trashState === "deleting" ? true : undefined}
      onContextMenu={onContextMenu}
      draggable={draggable}
      onDragStart={onRowDragStart ? () => onRowDragStart() : undefined}
      onDragOver={onRowDragOver}
      onDrop={onRowDrop}
      onDragEnd={onRowDragEnd}
    >
      {isRenaming ? (
        <div className="view-row session-row-main session-row-editing">
          <StateIcon session={s} fresh={fresh} />
          <input
            ref={renameInputRef}
            className="session-title-input"
            aria-label={t("sessionList.editTitleLabel")}
            maxLength={200}
            value={renameDraft}
            onChange={(e) => onSetRenameDraft(e.target.value)}
            onBlur={onCommitRename}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.stopPropagation();
                onCommitRename();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onCancelRename();
              }
            }}
          />
        </div>
      ) : (
        <>
          <button
            type="button"
            ref={isFocused ? focusedRef : undefined}
            className={`view-row view-row-hover session-row-main${
              isFocused ? " session-row-focused" : ""
            }`}
            style={
              {
                "--org-color": resolveOrgColor(s.org, orgColors),
              } as React.CSSProperties
            }
            aria-current={
              s.cockpitTerminalId === selectedCockpitTerminalId
                ? "true"
                : undefined
            }
            // Keep the window name in aria-label for row identification and a11y.
            // Pair it with the summary only when one exists; the visible label may
            // fall back to the name, but the aria-label must not repeat it.
            aria-label={
              summaryTitle !== null ? `${s.name} ${summaryTitle}` : s.name
            }
            // Expand via double-click/Enter. A single click is the focus ring only (to prevent accidental triggering).
            title={t("sessionList.openHint")}
            onClick={() => onFocusRow(s.cockpitTerminalId)}
            onDoubleClick={() => onSelect(s.cockpitTerminalId)}
          >
            <StateIcon session={s} fresh={fresh} />
            <ActivityChips session={s} shellStalled={shellStalled} />
            <span className="session-title">
              {" "}
              {displayTitle}
              <StartupLine step={s.startupStep} />
            </span>
            {poppedOut && (
              <span
                className="material-symbols-outlined session-popped-out-mark"
                role="img"
                aria-label={t("popOut.inOwnWindow")}
                title={t("popOut.inOwnWindow")}
              >
                open_in_new
              </span>
            )}
          </button>
          {trashState === "deleting" ? (
            <span className="session-row-deleting-label">
              {t("sessionList.deleting")}
            </span>
          ) : trashState === "idle" ? (
            <button
              type="button"
              className="session-row-close"
              aria-label={t("sessionList.closeRow", { name: s.name })}
              title={t("common.close")}
              onClick={(e) => {
                e.stopPropagation();
                onTrash(s.cockpitTerminalId);
              }}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                delete
              </span>
            </button>
          ) : (
            <button
              type="button"
              className={`session-row-close ${ARMED_TRASH_CLASS}`}
              aria-label={t("sessionList.closeRowArmed", { name: s.name })}
              title={t("sessionList.closeRowArmedHint")}
              // aria-disabled rather than disabled: a disabled button drops keyboard focus, and the
              // second Enter/Space would go nowhere. The click itself is ignored until it settles.
              aria-disabled={trashState === "settling" ? true : undefined}
              onClick={(e) => {
                e.stopPropagation();
                onTrash(s.cockpitTerminalId);
              }}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                delete
              </span>
              {t("common.delete")}
            </button>
          )}
          {confirming && (
            <span className="session-row-confirm">
              <button
                type="button"
                className="session-confirm-ok"
                aria-label={t("sessionList.closeRowConfirm", { name: s.name })}
                title={t("common.close")}
                onClick={() => onConfirmClose(s.cockpitTerminalId)}
              >
                {t("common.close")}
              </button>
              <button
                type="button"
                className="session-confirm-cancel"
                aria-label={t("sessionList.cancelClose")}
                title={t("common.cancel")}
                onClick={onCancelConfirm}
              >
                {t("common.cancel")}
              </button>
            </span>
          )}
        </>
      )}
    </div>
  );
}

/** A just-closed row shrinking away in its place, so the rows below follow it up. */
export function ClosingCockpitTerminalRow({
  cockpitTerminal: s,
  conversationTitles,
}: {
  cockpitTerminal: CockpitTerminalInfo;
  conversationTitles: TitleMap;
}) {
  const custom = effectiveCustomTitle(conversationTitles, s);
  return (
    <div
      className="collapsible"
      data-motion="exiting"
      style={MOTION_STYLE}
      inert
    >
      <div className="collapsible-inner">
        <div className="session-row session-row-deleting">
          <div className="view-row session-row-main">
            <StateIcon session={s} fresh={isFresh(s, custom)} />
            <span className="session-title"> {resolveTitle(custom, s)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
