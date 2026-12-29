import { z } from "zod";

import { type ClaudeArgsProblem, parseClaudeArgs } from "./claude-args.js";

/**
 * A named set of extra `claude` options the launch-options form offers. `args` is the text as typed,
 * parsed with {@link parseClaudeArgs} when the preset is used.
 */
export interface LaunchPreset {
  name: string;
  args: string;
}

export const launchPresetSchema = z.object({
  name: z.string(),
  args: z.string(),
});

/** The saved presets (`launchPresets` in config.json); a missing or malformed list reads as none. */
export const launchPresetsSchema = z
  .array(launchPresetSchema)
  .catch(() => [])
  .default(() => []);

export type LaunchPresetProblem =
  | { kind: "no_name" }
  | { kind: "no_args" }
  | { kind: "args"; problem: ClaudeArgsProblem };

/** Why a preset cannot be saved, or null when it can. */
export function launchPresetProblem(
  preset: LaunchPreset,
): LaunchPresetProblem | null {
  if (preset.name.trim() === "") return { kind: "no_name" };
  const parsed = parseClaudeArgs(preset.args);
  if (!parsed.ok) return { kind: "args", problem: parsed.problem };
  if (parsed.args.length === 0) return { kind: "no_args" };
  return null;
}

/** The preset as it is saved: name and options text without surrounding whitespace. */
export function tidyLaunchPreset(preset: LaunchPreset): LaunchPreset {
  return { name: preset.name.trim(), args: preset.args.trim() };
}
