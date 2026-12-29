import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  CLAUDE_ARG_MAX_LENGTH,
  CLAUDE_ARGS_MAX_COUNT,
  CLAUDE_ARGS_SET_BY_ZASHIKI,
  CLAUDE_ARGS_UNUSABLE_IN_TERMINAL,
  claudeArgsSchema,
  parseClaudeArgs,
} from "./claude-args.js";

describe("parseClaudeArgs", () => {
  it("is an empty list for empty or blank input", () => {
    expect(parseClaudeArgs("")).toEqual({ ok: true, args: [] });
    expect(parseClaudeArgs("   \t ")).toEqual({ ok: true, args: [] });
  });

  it("splits on any run of whitespace", () => {
    expect(parseClaudeArgs("  --chrome   --model\topus ")).toEqual({
      ok: true,
      args: ["--chrome", "--model", "opus"],
    });
  });

  it("groups a quoted value with spaces and drops the quotes", () => {
    expect(
      parseClaudeArgs(`--append-system-prompt "be brief" --name 'my run'`),
    ).toEqual({
      ok: true,
      args: ["--append-system-prompt", "be brief", "--name", "my run"],
    });
  });

  it("joins quoted and unquoted parts of one word", () => {
    expect(parseClaudeArgs(`--model="opus 4" a'b c'd`)).toEqual({
      ok: true,
      args: ["--model=opus 4", "ab cd"],
    });
  });

  it("keeps the other kind of quote inside a quoted value", () => {
    expect(parseClaudeArgs(`"it's" 'say "hi"'`)).toEqual({
      ok: true,
      args: ["it's", 'say "hi"'],
    });
  });

  it("keeps an empty quoted value as an empty argument", () => {
    expect(parseClaudeArgs(`--name ""`)).toEqual({
      ok: true,
      args: ["--name", ""],
    });
  });

  it("refuses an unclosed quote", () => {
    expect(parseClaudeArgs(`--name "my run`)).toEqual({
      ok: false,
      problem: { kind: "unclosed_quote" },
    });
    expect(parseClaudeArgs(`it's`)).toEqual({
      ok: false,
      problem: { kind: "unclosed_quote" },
    });
  });

  it("refuses an option Zashiki sets itself, also in its --flag=value form", () => {
    for (const input of [
      "--resume",
      "-r abc",
      "--chrome --session-id 1",
      "--settings={}",
      "--resume=abc",
      "-c",
    ]) {
      const result = parseClaudeArgs(input);
      expect(result.ok, input).toBe(false);
      if (!result.ok) expect(result.problem.kind, input).toBe("set_by_zashiki");
    }
    expect(parseClaudeArgs("--chrome --resume=abc")).toEqual({
      ok: false,
      problem: { kind: "set_by_zashiki", arg: "--resume" },
    });
  });

  it("refuses an option that cannot run in a Zashiki terminal", () => {
    expect(parseClaudeArgs("-p hello")).toEqual({
      ok: false,
      problem: { kind: "unusable_in_terminal", arg: "-p" },
    });
    expect(parseClaudeArgs("--worktree=feature")).toEqual({
      ok: false,
      problem: { kind: "unusable_in_terminal", arg: "--worktree" },
    });
  });

  it("does not mistake an option that only starts like a reserved one", () => {
    expect(parseClaudeArgs("--resume-later --print-mode")).toEqual({
      ok: true,
      args: ["--resume-later", "--print-mode"],
    });
  });

  it("checks a quoted word the same way as an unquoted one", () => {
    expect(parseClaudeArgs(`"--resume"`).ok).toBe(false);
  });

  it("refuses more arguments, or a longer one, than the wire accepts", () => {
    const many = Array.from(
      { length: CLAUDE_ARGS_MAX_COUNT + 1 },
      (_, i) => `a${i}`,
    ).join(" ");
    expect(parseClaudeArgs(many)).toEqual({
      ok: false,
      problem: { kind: "too_many" },
    });
    expect(parseClaudeArgs("x".repeat(CLAUDE_ARG_MAX_LENGTH + 1))).toEqual({
      ok: false,
      problem: { kind: "too_long" },
    });
  });

  it("produces only lists the wire schema accepts", () => {
    for (const input of ["", "--chrome --model opus", `--name "a b"`]) {
      const result = parseClaudeArgs(input);
      expect(result.ok).toBe(true);
      if (result.ok)
        expect(claudeArgsSchema.parse(result.args)).toEqual(result.args);
    }
  });
});

describe("claudeArgsSchema", () => {
  it("caps the count and the length of each argument", () => {
    expect(
      claudeArgsSchema.safeParse(Array(CLAUDE_ARGS_MAX_COUNT).fill("a"))
        .success,
    ).toBe(true);
    expect(
      claudeArgsSchema.safeParse(Array(CLAUDE_ARGS_MAX_COUNT + 1).fill("a"))
        .success,
    ).toBe(false);
    expect(
      claudeArgsSchema.safeParse(["x".repeat(CLAUDE_ARG_MAX_LENGTH + 1)])
        .success,
    ).toBe(false);
  });

  /**
   * The server refuses the same options before it launches anything. Reading the Rust source is what
   * makes adding one on one side fail here rather than letting the two drift.
   */
  it("matches the reserved list the server enforces", () => {
    const source = readFileSync(
      fileURLToPath(
        new URL(
          "../../../crates/zashiki-server/src/claude_args.rs",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    const start = source.indexOf("const RESERVED_CLAUDE_ARGS");
    const list = source.slice(start, source.indexOf("];", start));
    const serverReserved = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(serverReserved.length).toBeGreaterThan(0);
    expect([...serverReserved].sort()).toEqual(
      [
        ...CLAUDE_ARGS_SET_BY_ZASHIKI,
        ...CLAUDE_ARGS_UNUSABLE_IN_TERMINAL,
      ].sort(),
    );

    const limit = (name: string): number =>
      Number(new RegExp(`const ${name}: usize = (\\d+);`).exec(source)?.[1]);
    expect(limit("CLAUDE_ARGS_MAX_COUNT")).toBe(CLAUDE_ARGS_MAX_COUNT);
    expect(limit("CLAUDE_ARG_MAX_LEN")).toBe(CLAUDE_ARG_MAX_LENGTH);
  });
});
