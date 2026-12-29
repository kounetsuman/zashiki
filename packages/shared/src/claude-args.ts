import { z } from "zod";

/** Most extra `claude` arguments one launch carries. Mirrored by the server (`claude_args.rs`). */
export const CLAUDE_ARGS_MAX_COUNT = 64;
/** Longest single extra `claude` argument. Mirrored by the server (`claude_args.rs`). */
export const CLAUDE_ARG_MAX_LENGTH = 1024;

/** Options Zashiki passes on every launch, so a second copy would fight its own. */
export const CLAUDE_ARGS_SET_BY_ZASHIKI = [
  "--resume",
  "-r",
  "--continue",
  "-c",
  "--session-id",
  "--fork-session",
  "--from-pr",
  "--teleport",
  "--settings",
] as const;

/** Options that print and exit, or run the session somewhere other than this terminal. */
export const CLAUDE_ARGS_UNUSABLE_IN_TERMINAL = [
  "--print",
  "-p",
  "--bg",
  "--background",
  "--cloud",
  "--desktop",
  "--worktree",
  "-w",
  "--tmux",
  "--help",
  "-h",
  "--version",
  "-v",
] as const;

/** The extra arguments one launch adds to its `claude` command. */
export const claudeArgsSchema = z
  .array(z.string().max(CLAUDE_ARG_MAX_LENGTH))
  .max(CLAUDE_ARGS_MAX_COUNT);

export type ClaudeArgsProblem =
  | { kind: "unclosed_quote" }
  | { kind: "too_many" }
  | { kind: "too_long" }
  | { kind: "set_by_zashiki"; arg: string }
  | { kind: "unusable_in_terminal"; arg: string };

export type ClaudeArgsResult =
  | { ok: true; args: string[] }
  | { ok: false; problem: ClaudeArgsProblem };

/** Splits on whitespace; `'…'` and `"…"` keep spaces inside one word and are removed. Null for an unclosed quote. */
function splitWords(input: string): string[] | null {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  for (const ch of input) {
    if (quote !== null) {
      if (ch === quote) quote = null;
      else word += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      inWord = true;
    } else if (/\s/.test(ch)) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else {
      word += ch;
      inWord = true;
    }
  }
  if (quote !== null) return null;
  if (inWord) words.push(word);
  return words;
}

const matchesOption = (arg: string, option: string): boolean =>
  arg === option || arg.startsWith(`${option}=`);

function reservedProblem(arg: string): ClaudeArgsProblem | null {
  const setByZashiki = CLAUDE_ARGS_SET_BY_ZASHIKI.find((o) =>
    matchesOption(arg, o),
  );
  if (setByZashiki !== undefined)
    return { kind: "set_by_zashiki", arg: setByZashiki };
  const unusable = CLAUDE_ARGS_UNUSABLE_IN_TERMINAL.find((o) =>
    matchesOption(arg, o),
  );
  if (unusable !== undefined)
    return { kind: "unusable_in_terminal", arg: unusable };
  return null;
}

/** Turns what was typed after `claude` into the argument list one launch adds, or says why it cannot. */
export function parseClaudeArgs(input: string): ClaudeArgsResult {
  const args = splitWords(input);
  if (args === null) return { ok: false, problem: { kind: "unclosed_quote" } };
  if (args.length > CLAUDE_ARGS_MAX_COUNT)
    return { ok: false, problem: { kind: "too_many" } };
  if (args.some((a) => a.length > CLAUDE_ARG_MAX_LENGTH))
    return { ok: false, problem: { kind: "too_long" } };
  for (const arg of args) {
    const problem = reservedProblem(arg);
    if (problem !== null) return { ok: false, problem };
  }
  return { ok: true, args };
}
