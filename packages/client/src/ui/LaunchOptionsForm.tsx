import {
  type LaunchPreset,
  launchPresetProblem,
  parseClaudeArgs,
  tidyLaunchPreset,
} from "@zashiki/shared";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { claudeArgsProblemText } from "./launch-options-text.js";

export interface LaunchOptionsFormProps {
  title: string;
  submitLabel: string;
  /** One muted line under the field saying what submitting does beyond the launch itself. */
  note?: string;
  /** Saved options offered under the field; picking one fills the field. */
  presets?: readonly LaunchPreset[];
  /** Saves the field's text as a new preset. Omit to leave out "Save as preset". */
  onSavePreset?(preset: LaunchPreset): void;
  onCancel(): void;
  /** The options to add to this one `claude` launch; empty for a plain launch. */
  onSubmit(claudeArgs: string[]): void;
}

/** The one-line `claude …` field a context menu turns into, for starting or restarting with extra options. */
export function LaunchOptionsForm({
  title,
  submitLabel,
  note,
  presets = [],
  onSavePreset,
  onCancel,
  onSubmit,
}: LaunchOptionsFormProps) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  // The name being typed for "Save as preset"; null while the control is still the plain button.
  const [presetName, setPresetName] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);
  const naming = presetName !== null;
  useEffect(() => {
    if (naming) nameRef.current?.focus();
  }, [naming]);
  const parsed = parseClaudeArgs(text);
  const hasOptions = parsed.ok && parsed.args.length > 0;
  const newPreset = tidyLaunchPreset({ name: presetName ?? "", args: text });
  const canSavePreset = launchPresetProblem(newPreset) === null;

  const submit = (): void => {
    if (parsed.ok) onSubmit(parsed.args);
  };

  const pickPreset = (preset: LaunchPreset): void => {
    setText(preset.args);
    inputRef.current?.focus();
  };

  const stopNaming = (): void => {
    setPresetName(null);
    inputRef.current?.focus();
  };

  const savePreset = (): void => {
    if (!canSavePreset) return;
    onSavePreset?.(newPreset);
    stopNaming();
  };

  const onEnter =
    (action: () => void) =>
    (e: React.KeyboardEvent<HTMLInputElement>): void => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "Enter") {
        e.preventDefault();
        action();
      }
    };

  // Keys stop here so they don't run the session list's shortcuts, which also
  // keeps Escape from the menu's own window listener, so the form closes itself.
  const onFormKeyDown = (e: React.KeyboardEvent<HTMLFormElement>): void => {
    e.stopPropagation();
    if (e.key === "Escape" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (naming) stopNaming();
      else onCancel();
    }
  };

  return (
    // Clicks would close the menu through its backdrop.
    <form
      className="launch-options"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={onFormKeyDown}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="launch-options-title">{title}</div>
      <div className="launch-options-field">
        <span className="launch-options-prefix" aria-hidden="true">
          claude
        </span>
        <input
          ref={inputRef}
          className="launch-options-input"
          type="text"
          aria-label={t("launchOptions.fieldLabel")}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onEnter(submit)}
        />
      </div>
      {!parsed.ok && (
        <p className="launch-options-error" role="alert">
          {claudeArgsProblemText(t, parsed.problem)}
        </p>
      )}
      {note !== undefined && <p className="launch-options-note">{note}</p>}
      {presets.length > 0 && (
        <ul
          className="launch-options-presets"
          aria-label={t("launchOptions.presets")}
        >
          {presets.map((preset, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: names may repeat, and the list is replaced as a whole
            <li key={i}>
              <button
                type="button"
                className="launch-options-preset"
                onClick={() => pickPreset(preset)}
              >
                <span className="launch-options-preset-name">
                  {preset.name}
                </span>
                <span className="launch-options-preset-args">
                  {preset.args}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {onSavePreset !== undefined &&
        (naming ? (
          <div className="launch-options-save-preset">
            <input
              ref={nameRef}
              className="launch-options-preset-name-input"
              type="text"
              aria-label={t("launchOptions.presetName")}
              placeholder={t("launchOptions.presetName")}
              autoComplete="off"
              spellCheck={false}
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              onKeyDown={onEnter(savePreset)}
            />
            <button
              type="button"
              className="launch-options-button"
              disabled={!canSavePreset}
              onClick={savePreset}
            >
              {t("launchOptions.savePreset")}
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="launch-options-text-button"
            disabled={!hasOptions}
            onClick={() => setPresetName("")}
          >
            {t("launchOptions.saveAsPreset")}
          </button>
        ))}
      <div className="launch-options-actions">
        <button
          type="button"
          className="launch-options-button"
          onClick={onCancel}
        >
          {t("common.cancel")}
        </button>
        <button
          type="submit"
          className="launch-options-button launch-options-submit"
          disabled={!parsed.ok}
        >
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
