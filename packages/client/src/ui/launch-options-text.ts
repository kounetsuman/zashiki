import {
  CLAUDE_ARG_MAX_LENGTH,
  CLAUDE_ARGS_MAX_COUNT,
  type ClaudeArgsProblem,
  type LaunchPresetProblem,
} from "@zashiki/shared";
import type { useTranslation } from "react-i18next";

type TFunction = ReturnType<typeof useTranslation>["t"];

/** The line shown under a `claude` options field that cannot be launched as typed. */
export function claudeArgsProblemText(
  t: TFunction,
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

/** The line shown under a preset that cannot be saved. */
export function launchPresetProblemText(
  t: TFunction,
  problem: LaunchPresetProblem,
): string {
  switch (problem.kind) {
    case "no_name":
      return t("launchOptions.presetNoName");
    case "no_args":
      return t("launchOptions.presetNoArgs");
    case "args":
      return claudeArgsProblemText(t, problem.problem);
  }
}
