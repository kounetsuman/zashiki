import type { CockpitTerminalInfo, PhotoDelivery } from "@zashiki/shared";
import { resolveOrgColor, resolveOrgName } from "@zashiki/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  choiceAt,
  groupKey,
  isNewTerminalRow,
  locateChoice,
  moveGroup,
  moveRow,
  newTerminalOrg,
  type PickerChoice,
  type PickerGroup,
  type PickerSelection,
  pickerGroups,
  selectedTerminal,
} from "../lib/photo-picker.js";
import { Modal } from "./Modal.js";
import "./PhotoPickerModal.css";

const SHOWN_THUMBNAILS = 6;

export interface PhotoPickerModalProps {
  delivery: PhotoDelivery;
  imageUrl(index: number): string;
  cockpitTerminals: readonly CockpitTerminalInfo[];
  orgs: readonly string[];
  orgColors: Record<string, string>;
  orgAliases: Record<string, string>;
  titleOf(terminal: CockpitTerminalInfo): string;
  /** Why the last paste was refused, shown until the next try. */
  refusal?: string | null;
  onPaste(cockpitTerminalId: string): void;
  /** Opens a new Cockpit Terminal in the org and pastes there once Claude Code is ready. */
  onPasteNew(org: string): void;
  onDiscard(): void;
}

/**
 * Asks where photos sent from the phone go: the recommended Cockpit Terminals and each org's on the
 * left, the chosen column's terminals on the right, under them a row that opens a new terminal in an
 * org picked in place. It opens on the first recommendation, so Enter alone pastes there. Closing it
 * throws the photos away.
 */
export function PhotoPickerModal({
  delivery,
  imageUrl,
  cockpitTerminals,
  orgs,
  orgColors,
  orgAliases,
  titleOf,
  refusal = null,
  onPaste,
  onPasteNew,
  onDiscard,
}: PhotoPickerModalProps) {
  const { t } = useTranslation();
  const groups = useMemo(
    () => pickerGroups(cockpitTerminals, orgs, delivery.recommended),
    [cockpitTerminals, orgs, delivery.recommended],
  );
  const [choice, setChoice] = useState<PickerChoice | null>(null);
  const selection = locateChoice(groups, choice);
  const target = selectedTerminal(groups, selection);
  const onNewRow = isNewTerminalRow(groups, selection);
  // Picked per column, so another column's row still starts on its own org.
  const [pickedOrgs, setPickedOrgs] = useState<Record<string, string>>({});
  const shownGroup = groups[selection.group];
  const shownGroupKey = shownGroup === undefined ? "" : groupKey(shownGroup);
  const newOrg =
    pickedOrgs[shownGroupKey] ?? newTerminalOrg(groups, selection, orgs);
  const setSelection = (next: PickerSelection): void =>
    setChoice(choiceAt(groups, next));

  const listRef = useRef<HTMLDivElement>(null);
  // After the Modal frame has focused its own box, so arrow keys reach the list.
  useEffect(() => {
    const timer = setTimeout(() => listRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);

  const paste = () => {
    if (target !== null) onPaste(target.cockpitTerminalId);
    else if (onNewRow && newOrg !== null) onPasteNew(newOrg);
  };

  const onListKey = (e: React.KeyboardEvent): void => {
    if (e.nativeEvent.isComposing) return;
    // The org dropdown keeps its own arrow keys; Enter there still pastes.
    if (e.target instanceof HTMLSelectElement) {
      if (e.key === "Enter" && newOrg !== null) {
        e.preventDefault();
        onPasteNew(newOrg);
      }
      return;
    }
    const moves: Record<string, () => PickerSelection> = {
      ArrowUp: () => moveRow(groups, selection, -1),
      ArrowDown: () => moveRow(groups, selection, 1),
      ArrowLeft: () => moveGroup(groups, selection, -1),
      ArrowRight: () => moveGroup(groups, selection, 1),
    };
    const move = moves[e.key];
    if (move !== undefined) {
      e.preventDefault();
      setSelection(move());
    } else if (e.key === "Enter") {
      e.preventDefault();
      paste();
    }
  };

  const groupLabel = (group: PickerGroup): string =>
    group.kind === "recommended"
      ? `★ ${t("photoPicker.recommended")}`
      : resolveOrgName(group.org, orgAliases);

  const shown = Math.min(delivery.imageCount, SHOWN_THUMBNAILS);

  return (
    <Modal
      title={t("photoPicker.title", { count: delivery.imageCount })}
      closeLabel={t("photoPicker.discard")}
      onClose={onDiscard}
      className="photo-picker"
    >
      <div className="photo-picker-thumbnails">
        {Array.from({ length: shown }, (_, index) => (
          <img
            // biome-ignore lint/suspicious/noArrayIndexKey: the images of one delivery never reorder
            key={index}
            className="photo-picker-thumbnail"
            src={imageUrl(index)}
            alt=""
          />
        ))}
        {delivery.imageCount > shown && (
          <span className="photo-picker-more">
            {t("photoPicker.moreImages", {
              count: delivery.imageCount - shown,
            })}
          </span>
        )}
      </div>
      <div className="photo-picker-columns">
        {groups.length > 0 && (
          <nav
            className="photo-picker-groups"
            aria-label={t("photoPicker.orgs")}
          >
            {groups.map((group, index) => (
              <button
                key={group.kind === "org" ? group.org : group.kind}
                type="button"
                className="photo-picker-group"
                aria-pressed={index === selection.group}
                onClick={() => {
                  setSelection({ group: index, row: 0 });
                  listRef.current?.focus();
                }}
              >
                {group.kind === "org" && (
                  <span
                    className="photo-picker-dot"
                    style={{
                      background: resolveOrgColor(group.org, orgColors),
                    }}
                    aria-hidden="true"
                  />
                )}
                {groupLabel(group)}
              </button>
            ))}
          </nav>
        )}
        <div
          ref={listRef}
          className="photo-picker-terminals"
          role="listbox"
          tabIndex={0}
          aria-label={t("photoPicker.terminals")}
          aria-activedescendant={
            target === null ? NEW_TERMINAL_OPTION_ID : optionId(target)
          }
          onKeyDown={onListKey}
        >
          {shownGroup?.terminals.map((terminal, row) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the listbox handles the keys for its options
            <div
              key={terminal.cockpitTerminalId}
              id={optionId(terminal)}
              role="option"
              tabIndex={-1}
              aria-selected={row === selection.row}
              className="photo-picker-terminal"
              onClick={() => setSelection({ group: selection.group, row })}
              onDoubleClick={() => onPaste(terminal.cockpitTerminalId)}
            >
              <span
                className="photo-picker-dot"
                style={{
                  background: resolveOrgColor(terminal.org, orgColors),
                }}
                aria-hidden="true"
              />
              <span className="photo-picker-terminal-title">
                {titleOf(terminal)}
              </span>
            </div>
          ))}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: the listbox handles the keys for its options */}
          <div
            id={NEW_TERMINAL_OPTION_ID}
            role="option"
            tabIndex={-1}
            aria-selected={onNewRow}
            className="photo-picker-terminal photo-picker-new"
            onClick={() =>
              setSelection({
                group: selection.group,
                row: shownGroup?.terminals.length ?? 0,
              })
            }
          >
            <span className="photo-picker-new-label">
              {t("photoPicker.newTerminal")}
            </span>
            {newOrg !== null && (
              <span
                className="photo-picker-dot"
                style={{ background: resolveOrgColor(newOrg, orgColors) }}
                aria-hidden="true"
              />
            )}
            <select
              className="photo-picker-org-select"
              aria-label={t("photoPicker.newTerminalOrg")}
              value={newOrg ?? ""}
              disabled={orgs.length === 0}
              onChange={(e) => {
                setPickedOrgs({
                  ...pickedOrgs,
                  [shownGroupKey]: e.target.value,
                });
                setSelection({
                  group: selection.group,
                  row: shownGroup?.terminals.length ?? 0,
                });
              }}
            >
              {orgs.map((org) => (
                <option key={org} value={org}>
                  {resolveOrgName(org, orgAliases)}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
      {refusal !== null && (
        <p className="photo-picker-refusal" role="alert">
          {refusal}
        </p>
      )}
      <footer className="photo-picker-footer">
        <span className="photo-picker-hint">{t("photoPicker.hint")}</span>
        <button
          type="button"
          className="photo-picker-button"
          onClick={onDiscard}
        >
          {t("photoPicker.discard")}
        </button>
        <button
          type="button"
          className="photo-picker-button photo-picker-paste"
          disabled={target === null && newOrg === null}
          onClick={paste}
        >
          {t("photoPicker.paste")}
        </button>
      </footer>
    </Modal>
  );
}

const NEW_TERMINAL_OPTION_ID = "photo-picker-new-terminal";

function optionId(terminal: CockpitTerminalInfo): string {
  return `photo-picker-${terminal.cockpitTerminalId}`;
}
