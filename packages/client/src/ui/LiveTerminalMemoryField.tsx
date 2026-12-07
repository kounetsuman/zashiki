import {
  LIVE_TERMINAL_MEMORY_PERCENT_MAX,
  LIVE_TERMINAL_MEMORY_PERCENT_MIN,
} from "@zashiki/shared";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { useUnsavedField } from "./unsaved-changes.js";

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/** A memory size in GB to one decimal place (whole when exact) from 1 GB up, and in whole MB below. */
export function formatMemorySize(bytes: number): string {
  if (bytes < GIB) return `${Math.round(bytes / MIB)} MB`;
  const gib = Math.round((bytes / GIB) * 10) / 10;
  return `${gib} GB`;
}

const parseWholePercent = (text: string): number | null => {
  const n = Number.parseInt(text, 10);
  return Number.isInteger(n) && n >= LIVE_TERMINAL_MEMORY_PERCENT_MIN
    ? Math.min(n, LIVE_TERMINAL_MEMORY_PERCENT_MAX)
    : null;
};

export interface LiveTerminalMemoryFieldProps {
  value: number;
  /** This machine's physical memory; null hides the amount the percent works out to. */
  machineMemoryBytes: number | null;
  onSave(percent: number): void;
}

/** Editor for the share of this machine's memory used to keep recently used terminals ready. */
export function LiveTerminalMemoryField({
  value,
  machineMemoryBytes,
  onSave,
}: LiveTerminalMemoryFieldProps) {
  const { t } = useTranslation();
  const inputId = useId();
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  const dirty = draft !== value;
  const save = () => onSave(draft);
  useUnsavedField("live-terminal-memory", dirty, {
    save,
    discard: () => setDraft(value),
  });

  return (
    <div className="settings-field settings-field-column live-terminal-memory">
      <div className="live-terminal-memory-row">
        <label className="settings-label" htmlFor={inputId}>
          {t("settings.liveTerminalMemory.label")}
        </label>
        <input
          id={inputId}
          type="number"
          className="live-terminal-memory-input"
          min={LIVE_TERMINAL_MEMORY_PERCENT_MIN}
          max={LIVE_TERMINAL_MEMORY_PERCENT_MAX}
          step={1}
          value={draft}
          onChange={(e) => {
            const n = parseWholePercent(e.target.value);
            if (n !== null) setDraft(n);
          }}
        />
        <span className="live-terminal-memory-unit">%</span>
      </div>
      {machineMemoryBytes !== null && (
        <span className="settings-hint">
          {t("settings.liveTerminalMemory.amount", {
            amount: formatMemorySize((machineMemoryBytes * draft) / 100),
            total: formatMemorySize(machineMemoryBytes),
          })}
        </span>
      )}
      <span className="settings-hint">
        {t("settings.liveTerminalMemory.hint")}
      </span>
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
