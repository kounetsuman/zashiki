import {
  FILE_SIZE_LIMIT_CEILING_BYTES,
  FILE_SIZE_LIMIT_FLOOR_BYTES,
  type FileSizeLimits,
} from "@zashiki/shared";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { NumberInput, SettingsRow } from "./settings-layout.js";
import { useUnsavedField } from "./unsaved-changes.js";

const MIB = 1024 * 1024;
const MIN_MIB = FILE_SIZE_LIMIT_FLOOR_BYTES / MIB;
const MAX_MIB = FILE_SIZE_LIMIT_CEILING_BYTES / MIB;

interface DraftMib {
  confirm: number;
  max: number;
}

const toMib = (bytes: number): number =>
  Math.max(MIN_MIB, Math.round(bytes / MIB));

const draftOf = (limits: FileSizeLimits): DraftMib => ({
  confirm: toMib(limits.confirmBytes),
  max: toMib(limits.maxBytes),
});

const parseWholeMib = (text: string, max: number): number | null => {
  const n = Number.parseInt(text, 10);
  return Number.isInteger(n) && n >= MIN_MIB ? Math.min(n, max) : null;
};

export interface FileSizeLimitsFieldProps {
  value: FileSizeLimits;
  onSave(limits: FileSizeLimits): void;
}

/**
 * Editor for how large a file the Viewer opens, in whole MB: the size over which it asks before
 * opening, and the maximum it opens at all. A confirmation size above the maximum is saved as the maximum.
 */
export function FileSizeLimitsField({
  value,
  onSave,
}: FileSizeLimitsFieldProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<DraftMib>(() => draftOf(value));
  const persisted = JSON.stringify(draftOf(value));
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed by the serialized persisted value, not the object identity
  useEffect(() => setDraft(draftOf(value)), [persisted]);

  const dirty = JSON.stringify(draft) !== persisted;
  const save = () => {
    const saved = {
      confirm: Math.min(draft.confirm, draft.max),
      max: draft.max,
    };
    onSave({ confirmBytes: saved.confirm * MIB, maxBytes: saved.max * MIB });
    setDraft(saved);
  };
  useUnsavedField("file-size-limits", dirty, {
    save,
    discard: () => setDraft(draftOf(value)),
  });

  return (
    <>
      <SettingsRow
        nameFor="control"
        name={t("settings.fileSizeLimits.confirm")}
        hint={t("settings.fileSizeLimits.confirmHint")}
      >
        {({ controlId, hintId }) => (
          <NumberInput
            id={controlId}
            aria-describedby={hintId}
            unit="MB"
            min={MIN_MIB}
            max={draft.max}
            step={1}
            value={draft.confirm}
            onChange={(e) => {
              const n = parseWholeMib(e.target.value, MAX_MIB);
              if (n !== null) setDraft((d) => ({ ...d, confirm: n }));
            }}
          />
        )}
      </SettingsRow>
      <SettingsRow
        nameFor="control"
        name={t("settings.fileSizeLimits.max")}
        hint={t("settings.fileSizeLimits.maxHint")}
      >
        {({ controlId, hintId }) => (
          <NumberInput
            id={controlId}
            aria-describedby={hintId}
            unit="MB"
            min={MIN_MIB}
            max={MAX_MIB}
            step={1}
            value={draft.max}
            onChange={(e) => {
              const n = parseWholeMib(e.target.value, MAX_MIB);
              if (n !== null) setDraft((d) => ({ ...d, max: n }));
            }}
          />
        )}
      </SettingsRow>
    </>
  );
}
