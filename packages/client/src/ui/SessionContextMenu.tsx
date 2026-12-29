import {
  type CockpitTerminalInfo,
  canRestartCockpitTerminal,
  claudeSessionId,
  type LaunchPreset,
  resolveOrgName,
} from "@zashiki/shared";
import type React from "react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LaunchOptionsForm } from "./LaunchOptionsForm.js";
import { RestartConfirm } from "./RestartConfirm.js";
import type { ContextMenu } from "./session-list-model.js";
import { clampMenuPos } from "./views.js";

/** The launch-options form's size, for keeping it on screen once the menu has turned into it. */
const LAUNCH_FORM_WIDTH = 330;
const LAUNCH_FORM_ROWS = 6;

export interface SessionContextMenuProps {
  menu: ContextMenu;
  cockpitTerminals: CockpitTerminalInfo[];
  /** org name -> display alias, for naming the org in the launch-options form. */
  orgAliases?: Readonly<Record<string, string>>;
  onNew(org: string): void;
  /** Starts a session with extra `claude` options. Omit to leave the item out. */
  onNewWithOptions?(org: string, claudeArgs: string[]): void;
  onClose(cockpitTerminalId: string): void;
  isRenamable(s: CockpitTerminalInfo): boolean;
  startRename(s: CockpitTerminalInfo): void;
  closeMenu(): void;
  onRename?(cockpitTerminalId: string, name: string, title: string): void;
  onDuplicate?(cockpitTerminalId: string): void;
  /** Relaunches a terminal whose process has ended. Rendered only for that state. */
  onRestart?(cockpitTerminalId: string): void;
  /** Restarts with extra `claude` options, ending a running claude first. Omit to leave the item out. */
  onRestartWithOptions?(cockpitTerminalId: string, claudeArgs: string[]): void;
  /** Saved options offered in the launch-options form. */
  launchPresets?: readonly LaunchPreset[];
  /** Saves a new preset from the launch-options form. Omit to leave out "Save as preset". */
  onSaveLaunchPreset?(preset: LaunchPreset): void;
  onCopySessionId?(cockpitTerminalId: string): void;
}

/**
 * The right-click menu overlay: New for an org area; Rename/Copy/Delete for a session row. The
 * "with options" items turn the menu itself into the launch-options form.
 */
export function SessionContextMenu({
  menu,
  cockpitTerminals,
  orgAliases = {},
  onNew,
  onNewWithOptions,
  onClose,
  isRenamable,
  startRename,
  closeMenu,
  onRename,
  onDuplicate,
  onRestart,
  onRestartWithOptions,
  launchPresets = [],
  onSaveLaunchPreset,
  onCopySessionId,
}: SessionContextMenuProps) {
  const { t } = useTranslation();
  // Replacing the menu in place, like the restart confirm, keeps one overlay on screen.
  const [launchForm, setLaunchForm] = useState(false);
  // A no_claude terminal still has a live shell that may be running something, so restarting it asks
  // for a second click. The timestamp makes that independent of where the confirm lands: a
  // double-click cannot reach it, whatever row the arming item happened to be on.
  const [restartArmed, setRestartArmed] = useState(false);
  const target =
    menu.kind === "row"
      ? cockpitTerminals.find(
          (s) => s.cockpitTerminalId === menu.cockpitTerminalId,
        )
      : undefined;
  // Re-checked while the confirm is on screen, not just when it was offered: a state.sync can land in
  // between and leave the terminal running again, or take it away entirely.
  const canRestart = target !== undefined && canRestartCockpitTerminal(target);

  // Dropped as soon as the terminal stops being restartable, so a row that goes away and comes back
  // does not return with the confirm already armed — the next click would then restart it outright.
  useEffect(() => {
    if (!canRestart) {
      setRestartArmed(false);
    }
  }, [canRestart]);
  const launchFormRows =
    LAUNCH_FORM_ROWS +
    launchPresets.length +
    (onSaveLaunchPreset !== undefined ? 1 : 0);
  const position = launchForm
    ? clampMenuPos(menu.x, menu.y, launchFormRows, LAUNCH_FORM_WIDTH)
    : { x: menu.x, y: menu.y };
  // The backdrop closes the menu on any click that reaches it, which would take the form away with it.
  const openLaunchForm = (e: React.MouseEvent): void => {
    e.stopPropagation();
    setLaunchForm(true);
  };
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: overlay purely for capturing clicks (Escape is handled by window keydown)
    // biome-ignore lint/a11y/noStaticElementInteractions: same as above (not an interactive widget, but a receiver for outside clicks)
    <div
      className="session-context-backdrop"
      onClick={closeMenu}
      onContextMenu={(e) => {
        e.preventDefault();
        closeMenu();
      }}
    >
      <div
        className="session-context-menu"
        role={launchForm ? "dialog" : "menu"}
        style={{ top: position.y, left: position.x }}
      >
        {launchForm && menu.kind === "org" ? (
          <LaunchOptionsForm
            title={t("launchOptions.newTitle", {
              org: resolveOrgName(menu.org, orgAliases),
            })}
            submitLabel={t("launchOptions.startSession")}
            presets={launchPresets}
            onSavePreset={onSaveLaunchPreset}
            onCancel={closeMenu}
            onSubmit={(claudeArgs) => {
              onNewWithOptions?.(menu.org, claudeArgs);
              closeMenu();
            }}
          />
        ) : launchForm && menu.kind === "row" ? (
          <LaunchOptionsForm
            title={t("launchOptions.restartTitle")}
            submitLabel={t("launchOptions.restartSubmit")}
            note={t("launchOptions.restartNote")}
            presets={launchPresets}
            onSavePreset={onSaveLaunchPreset}
            onCancel={closeMenu}
            onSubmit={(claudeArgs) => {
              onRestartWithOptions?.(menu.cockpitTerminalId, claudeArgs);
              closeMenu();
            }}
          />
        ) : menu.kind === "org" ? (
          <>
            <button
              type="button"
              role="menuitem"
              className="session-context-item"
              onClick={() => {
                onNew(menu.org);
                closeMenu();
              }}
            >
              {t("sessionList.newSession")}
            </button>
            {onNewWithOptions !== undefined && (
              <button
                type="button"
                role="menuitem"
                className="session-context-item"
                onClick={openLaunchForm}
              >
                {t("launchOptions.newSession")}
              </button>
            )}
          </>
        ) : restartArmed && canRestart ? (
          <RestartConfirm
            target={target}
            onCancel={() => setRestartArmed(false)}
            onConfirm={() => {
              onRestart?.(menu.cockpitTerminalId);
              closeMenu();
            }}
          />
        ) : (
          <>
            {onRename !== undefined &&
              (() => {
                const canRename = target !== undefined && isRenamable(target);
                return (
                  <button
                    type="button"
                    role="menuitem"
                    className="session-context-item"
                    disabled={!canRename}
                    title={
                      canRename ? undefined : t("sessionList.cannotRename")
                    }
                    onClick={() => {
                      if (target !== undefined) startRename(target);
                      closeMenu();
                    }}
                  >
                    {t("sessionList.rename")}
                  </button>
                );
              })()}
            {onDuplicate !== undefined &&
              (() => {
                const canDuplicate =
                  target !== undefined && claudeSessionId(target) !== null;
                return (
                  <button
                    type="button"
                    role="menuitem"
                    className="session-context-item"
                    disabled={!canDuplicate}
                    title={
                      canDuplicate ? undefined : t("common.cannotDuplicate")
                    }
                    onClick={() => {
                      onDuplicate(menu.cockpitTerminalId);
                      closeMenu();
                    }}
                  >
                    {t("common.duplicateSession")}
                  </button>
                );
              })()}
            {onRestartWithOptions !== undefined &&
              (() => {
                const hasConversation =
                  target !== undefined && claudeSessionId(target) !== null;
                return (
                  <button
                    type="button"
                    role="menuitem"
                    className="session-context-item"
                    disabled={!hasConversation}
                    title={
                      hasConversation
                        ? undefined
                        : t("launchOptions.cannotRestart")
                    }
                    onClick={openLaunchForm}
                  >
                    {t("launchOptions.restart")}
                  </button>
                );
              })()}
            {onRestart !== undefined && canRestart && (
              <button
                type="button"
                role="menuitem"
                className="session-context-item"
                onClick={(e) => {
                  // The backdrop closes the menu on any click that reaches it, which would
                  // discard the pending confirmation.
                  e.stopPropagation();
                  setRestartArmed(true);
                }}
              >
                {t("common.restartSession")}
              </button>
            )}
            {onCopySessionId !== undefined &&
              (() => {
                const canCopySessionId =
                  target !== undefined && claudeSessionId(target) !== null;
                return (
                  <button
                    type="button"
                    role="menuitem"
                    className="session-context-item"
                    disabled={!canCopySessionId}
                    title={
                      canCopySessionId
                        ? undefined
                        : t("common.cannotCopySessionId")
                    }
                    onClick={() => {
                      onCopySessionId(menu.cockpitTerminalId);
                      closeMenu();
                    }}
                  >
                    {t("common.copySessionId")}
                  </button>
                );
              })()}
            <button
              type="button"
              role="menuitem"
              className="session-context-item"
              onClick={() => {
                onClose(menu.cockpitTerminalId);
                closeMenu();
              }}
            >
              {t("sessionList.delete")}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
