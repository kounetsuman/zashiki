import {
  CLAUDE_ARG_MAX_LENGTH,
  CLAUDE_ARGS_MAX_COUNT,
  type ClaudeArgsProblem,
  parseClaudeArgs,
} from "@zashiki/shared";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

export interface LaunchOptionsFormProps {
  title: string;
  submitLabel: string;
  /** One muted line under the field saying what submitting does beyond the launch itself. */
  note?: string;
  onCancel(): void;
  /** The options to add to this one `claude` launch; empty for a plain launch. */
  onSubmit(claudeArgs: string[]): void;
}

function problemText(
  t: ReturnType<typeof useTranslation>["t"],
  problem: ClaudeArgsProblem,
): string {
  switch (problem.kind) {
    case "unclosed_quote":
      return t("launchOptions.unclosedQuote");
    case "too_many":
      return t("launchOptions.tooMany", { max: CLAUDE_ARGS_MAX_COUNT });
    case "too_long":
      return t("launchOptions.tooLong", { max: CLAUDE_ARG_MAX_LENGTH });
    case "set_by_zashiki":
      return t("launchOptions.setByZashiki", { arg: problem.arg });
    case "unusable_in_terminal":
      return t("launchOptions.unusableInTerminal", { arg: problem.arg });
  }
}

/** The one-line `claude …` field a context menu turns into, for starting or restarting with extra options. */
export function LaunchOptionsForm({
  title,
  submitLabel,
  note,
  onCancel,
  onSubmit,
}: LaunchOptionsFormProps) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);
  const parsed = parseClaudeArgs(text);

  const submit = (): void => {
    if (parsed.ok) onSubmit(parsed.args);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      submit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onCancel();
    }
  };

  return (
    // Clicks would close the menu through its backdrop, and keys would run the session list's shortcuts.
    <form
      className="launch-options"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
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
          onKeyDown={onKeyDown}
        />
      </div>
      {!parsed.ok && (
        <p className="launch-options-error" role="alert">
          {problemText(t, parsed.problem)}
        </p>
      )}
      {note !== undefined && <p className="launch-options-note">{note}</p>}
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
