import { LOG_FILE_MAX_MB_MAX, LOG_FILE_MAX_MB_MIN } from "@zashiki/shared";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  isImeInputLogEnabled,
  readLocalStorage,
  setImeInputLogEnabled,
} from "../lib/ime-input-log.js";
import { useUnsavedField } from "./unsaved-changes.js";

const LOG_FILES = [
  { file: "server.log", key: "server" },
  { file: "operations.log", key: "operations" },
  { file: "input.log", key: "input" },
] as const;

const parseWholeMb = (text: string): number | null => {
  const n = Number.parseInt(text, 10);
  return Number.isInteger(n) && n >= LOG_FILE_MAX_MB_MIN
    ? Math.min(n, LOG_FILE_MAX_MB_MAX)
    : null;
};

/** A "?" that explains the field it is beside, on hover and on keyboard focus. */
function HelpMark({ name, text }: { name: string; text: string }) {
  const tooltipId = useId();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const shown = hovered || focused;
  return (
    <>
      <button
        type="button"
        className="help-mark"
        aria-label={name}
        aria-describedby={shown ? tooltipId : undefined}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      >
        ?
      </button>
      {shown && (
        <span id={tooltipId} role="tooltip" className="help-mark-tooltip">
          {text}
        </span>
      )}
    </>
  );
}

/** Switch for recording what is typed into terminals. The choice is this machine's, not the config's. */
export function RecordInputField() {
  const { t } = useTranslation();
  const hintId = useId();
  const [on, setOn] = useState(() => isImeInputLogEnabled(readLocalStorage()));
  return (
    <div className="settings-field settings-field-column">
      <label className="settings-field settings-toggle">
        <input
          type="checkbox"
          checked={on}
          aria-describedby={hintId}
          onChange={(e) => {
            const storage = readLocalStorage();
            setImeInputLogEnabled(storage, e.target.checked);
            setOn(isImeInputLogEnabled(storage));
          }}
        />
        <span className="settings-label">
          {t("settings.logFiles.recordInput")}
        </span>
      </label>
      <span id={hintId} className="settings-hint">
        {t("settings.logFiles.recordInputHint")}
      </span>
    </div>
  );
}

export interface LogFilesFieldProps {
  maxMb: number;
  onSave(maxMb: number): void;
  /** Whether server.log takes new lines. */
  serverLogEnabled?: boolean;
  /** Whether operations.log takes new lines. */
  operationsLogEnabled?: boolean;
  onSetServerLogEnabled?(enabled: boolean): void;
  onSetOperationsLogEnabled?(enabled: boolean): void;
}

/** Editor for how large one log file grows, and what each log file holds. */
export function LogFilesField({ maxMb, onSave }: LogFilesFieldProps) {
  const { t } = useTranslation();
  const inputId = useId();
  const [draft, setDraft] = useState(maxMb);
  useEffect(() => setDraft(maxMb), [maxMb]);

  const dirty = draft !== maxMb;
  const save = () => onSave(draft);
  useUnsavedField("log-files", dirty, {
    save,
    discard: () => setDraft(maxMb),
  });

  return (
    <div className="settings-field settings-field-column">
      <div className="log-files-row">
        <label className="settings-label" htmlFor={inputId}>
          {t("settings.logFiles.maxSize")}
        </label>
        <HelpMark
          name={t("settings.logFiles.maxSizeHelpName")}
          text={t("settings.logFiles.maxSizeHelp")}
        />
        <input
          id={inputId}
          type="number"
          className="log-files-input"
          min={LOG_FILE_MAX_MB_MIN}
          max={LOG_FILE_MAX_MB_MAX}
          step={1}
          value={draft}
          onChange={(e) => {
            const n = parseWholeMb(e.target.value);
            if (n !== null) setDraft(n);
          }}
        />
        <span className="log-files-unit">MB</span>
      </div>
      <dl className="log-files-list">
        {LOG_FILES.map(({ file, key }) => (
          <div key={file}>
            <dt>{file}</dt>
            <dd>{t(`settings.logFiles.holds.${key}`)}</dd>
          </div>
        ))}
      </dl>
      <button
        type="button"
        className="settings-save"
        disabled={!dirty}
        onClick={save}
      >
        {t("settings.save")}
      </button>
    </div>
  );
}
