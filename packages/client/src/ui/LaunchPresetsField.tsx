import {
  type LaunchPreset,
  launchPresetProblem,
  tidyLaunchPreset,
} from "@zashiki/shared";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { launchPresetProblemText } from "./launch-options-text.js";
import { useUnsavedField } from "./unsaved-changes.js";

export interface LaunchPresetsFieldProps {
  value: readonly LaunchPreset[];
  onSave(presets: LaunchPreset[]): void;
}

/**
 * Editor for the saved launch-option presets: each one's name and options, plus adding and deleting.
 * Edits stay local until saved from the save bar, which sends the whole list; a list holding a preset
 * that cannot be saved stays unsaved, with the reason under that preset.
 */
export function LaunchPresetsField({ value, onSave }: LaunchPresetsFieldProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<LaunchPreset[]>(() => [...value]);
  // A missing name or options is only pointed out once a save was tried, not while a new row is empty.
  const [saveTried, setSaveTried] = useState(false);
  const persisted = JSON.stringify(value);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed by the serialized persisted value, not the object identity
  useEffect(() => {
    setDraft([...value]);
    setSaveTried(false);
  }, [persisted]);

  const tidied = draft.map(tidyLaunchPreset);
  const problems = draft.map(launchPresetProblem);
  const dirty = JSON.stringify(draft) !== persisted;
  useUnsavedField("launch-presets", dirty, {
    save: () => {
      if (problems.some((p) => p !== null)) {
        setSaveTried(true);
        return;
      }
      onSave(tidied);
      setDraft(tidied);
    },
    discard: () => {
      setDraft([...value]);
      setSaveTried(false);
    },
  });

  const setPreset = (index: number, patch: Partial<LaunchPreset>) =>
    setDraft((d) => d.map((p, i) => (i === index ? { ...p, ...patch } : p)));

  return (
    <div className="launch-presets">
      {draft.length === 0 && (
        <span className="settings-row-hint">
          {t("settings.launchPresets.empty")}
        </span>
      )}
      {draft.map((preset, i) => {
        const problem = problems[i] ?? null;
        const shown =
          problem !== null && (saveTried || problem.kind === "args")
            ? problem
            : null;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity besides their position while being edited
          <div key={i} className="launch-preset">
            <div className="launch-preset-row">
              <input
                type="text"
                className="settings-input launch-preset-name"
                aria-label={t("settings.launchPresets.name")}
                placeholder={t("settings.launchPresets.namePlaceholder")}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                value={preset.name}
                onChange={(e) => setPreset(i, { name: e.target.value })}
              />
              <input
                type="text"
                className="settings-input launch-preset-args"
                aria-label={t("settings.launchPresets.args")}
                placeholder="--chrome"
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                value={preset.args}
                onChange={(e) => setPreset(i, { args: e.target.value })}
              />
              <button
                type="button"
                className="settings-icon-button"
                aria-label={t("settings.launchPresets.delete")}
                title={t("settings.launchPresets.delete")}
                onClick={() => setDraft((d) => d.filter((_, j) => j !== i))}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  close
                </span>
              </button>
            </div>
            {shown !== null && (
              <p className="launch-preset-error" role="alert">
                {launchPresetProblemText(t, shown)}
              </p>
            )}
          </div>
        );
      })}
      <button
        type="button"
        className="settings-button launch-presets-add"
        onClick={() => setDraft((d) => [...d, { name: "", args: "" }])}
      >
        {t("settings.launchPresets.add")}
      </button>
    </div>
  );
}
