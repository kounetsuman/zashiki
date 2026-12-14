import { LOG_FILE_MAX_MB_MAX, LOG_FILE_MAX_MB_MIN } from "@zashiki/shared";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  isImeInputLogEnabled,
  readLocalStorage,
  setImeInputLogEnabled,
} from "../lib/ime-input-log.js";
import { NumberInput, SettingsRow, Switch } from "./settings-layout.js";
import { useUnsavedField } from "./unsaved-changes.js";

const parseWholeMb = (text: string): number | null => {
  const n = Number.parseInt(text, 10);
  return Number.isInteger(n) && n >= LOG_FILE_MAX_MB_MIN
    ? Math.min(n, LOG_FILE_MAX_MB_MAX)
    : null;
};

/** A log file's row, with a switch for whether it is written when the switch can be changed. */
function SwitchableLogFileRow({
  file,
  hint,
  enabled,
  onSetEnabled,
}: {
  file: string;
  hint: string;
  enabled: boolean | undefined;
  onSetEnabled: ((enabled: boolean) => void) | undefined;
}) {
  if (enabled === undefined || onSetEnabled === undefined) {
    return <SettingsRow name={file} hint={hint} />;
  }
  return (
    <SettingsRow nameFor="control" name={file} hint={hint}>
      {({ controlId, hintId }) => (
        <Switch
          id={controlId}
          aria-describedby={hintId}
          checked={enabled}
          onChange={(e) => onSetEnabled(e.target.checked)}
        />
      )}
    </SettingsRow>
  );
}

export interface LogFileRowsProps {
  /** Whether server.log takes new lines. */
  serverLogEnabled?: boolean;
  /** Whether operations.log takes new lines. */
  operationsLogEnabled?: boolean;
  onSetServerLogEnabled?(enabled: boolean): void;
  onSetOperationsLogEnabled?(enabled: boolean): void;
}

/**
 * One row per log file saying what it holds, each with its on/off switch. The input.log switch records
 * what is typed into terminals; that choice is this machine's, not the config's.
 */
export function LogFileRows({
  serverLogEnabled,
  operationsLogEnabled,
  onSetServerLogEnabled,
  onSetOperationsLogEnabled,
}: LogFileRowsProps) {
  const { t } = useTranslation();
  const [recordInput, setRecordInput] = useState(() =>
    isImeInputLogEnabled(readLocalStorage()),
  );
  return (
    <>
      <SwitchableLogFileRow
        file="server.log"
        hint={t("settings.logFiles.holds.server")}
        enabled={serverLogEnabled}
        onSetEnabled={onSetServerLogEnabled}
      />
      <SwitchableLogFileRow
        file="operations.log"
        hint={t("settings.logFiles.holds.operations")}
        enabled={operationsLogEnabled}
        onSetEnabled={onSetOperationsLogEnabled}
      />
      <SettingsRow
        nameFor="control"
        name="input.log"
        hint={t("settings.logFiles.holds.input")}
      >
        {({ controlId, hintId }) => (
          <Switch
            id={controlId}
            aria-describedby={hintId}
            checked={recordInput}
            onChange={(e) => {
              const storage = readLocalStorage();
              setImeInputLogEnabled(storage, e.target.checked);
              setRecordInput(isImeInputLogEnabled(storage));
            }}
          />
        )}
      </SettingsRow>
    </>
  );
}

export interface LogFilesFieldProps {
  maxMb: number;
  onSave(maxMb: number): void;
}

/** Editor for how large one log file grows. */
export function LogFilesField({ maxMb, onSave }: LogFilesFieldProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(maxMb);
  useEffect(() => setDraft(maxMb), [maxMb]);

  useUnsavedField("log-files", draft !== maxMb, {
    save: () => onSave(draft),
    discard: () => setDraft(maxMb),
  });

  return (
    <SettingsRow
      nameFor="control"
      name={t("settings.logFiles.maxSize")}
      hint={t("settings.logFiles.maxSizeHint")}
    >
      {({ controlId, hintId }) => (
        <NumberInput
          id={controlId}
          aria-describedby={hintId}
          unit="MB"
          min={LOG_FILE_MAX_MB_MIN}
          max={LOG_FILE_MAX_MB_MAX}
          step={1}
          value={draft}
          onChange={(e) => {
            const n = parseWholeMb(e.target.value);
            if (n !== null) setDraft(n);
          }}
        />
      )}
    </SettingsRow>
  );
}
