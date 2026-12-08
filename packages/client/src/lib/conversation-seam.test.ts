import type { ConversationItem } from "@zashiki/shared";
import { describe, expect, it } from "vitest";

import {
  normalizeForSeam,
  seamIndex,
  seamNeedles,
} from "./conversation-seam.js";

const BANNER = " ▐▛███▜▌   Claude Code v2.1.300";

const prompt = (text: string): ConversationItem => ({ kind: "prompt", text });
const reply = (text: string): ConversationItem => ({
  kind: "assistant_text",
  text,
});
const tool = (text: string): ConversationItem => ({
  kind: "tool_use",
  text,
  tool: "Bash",
});

describe("seamNeedles", () => {
  it("starts at the first reply or prompt below the banner nearest the top, skipping tool calls", () => {
    const rows = [
      "$ claude --resume",
      BANNER,
      "",
      "⏺ Bash(ls -la)",
      "  ⎿  a.txt",
      "",
      "⏺ The **build** passes now and the",
      "  `tests` too.",
      "",
      "> next please",
      "",
      "Claude Code v9.9.9 printed later",
    ];
    expect(seamNeedles(rows)).toEqual([
      "Thebuildpassesnowandtheteststoo.",
      "nextplease",
    ]);
  });

  it("finds nothing without a banner", () => {
    expect(seamNeedles(["⏺ hello", "> hi"])).toEqual([]);
  });

  it("reads the prompt marker of newer releases", () => {
    expect(seamNeedles([BANNER, "❯ fix it"])).toEqual(["fixit"]);
  });

  it("keeps only the start of a long message", () => {
    const [needle] = seamNeedles([BANNER, `● ${"word ".repeat(40)}`]);
    expect(needle).toBe("word".repeat(10));
  });
});

describe("normalizeForSeam", () => {
  it("drops whitespace and markdown marks", () => {
    expect(normalizeForSeam("## A *b* `c`\n  _d_ ~e~")).toBe("Abcde");
  });
});

describe("seamIndex", () => {
  const items = [
    prompt("hello"),
    reply("Sure, **done**."),
    tool("ls"),
    prompt("again"),
    reply("Sure, done."),
  ];

  it("is the newest prompt or reply the first matching needle starts", () => {
    expect(seamIndex(items, ["Sure,done"])).toBe(4);
    expect(seamIndex(items, ["hello"])).toBe(0);
  });

  it("tries the later needles when the first matches nothing", () => {
    expect(seamIndex(items, ["notdrawn", "again"])).toBe(3);
  });

  it("does not match tool calls", () => {
    expect(seamIndex(items, ["ls"])).toBeNull();
  });

  it("is null when nothing matches", () => {
    expect(seamIndex(items, [])).toBeNull();
    expect(seamIndex(items, ["missing"])).toBeNull();
  });
});
