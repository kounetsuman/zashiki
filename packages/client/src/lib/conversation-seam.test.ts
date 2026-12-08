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
    expect(seamNeedles([BANNER, "❯ fix the failing test"])).toEqual([
      "fixthefailingtest",
    ]);
  });

  it("keeps only the start of a long message", () => {
    const [needle] = seamNeedles([BANNER, `● ${"word ".repeat(40)}`]);
    expect(needle).toBe("word".repeat(10));
  });
});

describe("the seam of a terminal resumed in the middle of a run of tool calls", () => {
  const rows = [
    BANNER,
    "",
    '  └ 20:} from "./terminal-options.js";',
    "",
    '● Bash(cd ../app/packages/client && grep -n -E "onSelectionChange|copyText" src/ui/a.ts)',
    "  ⎿  12:  term.onSelectionChange(scheduleCopy),",
    "",
    "● Bash(cd ../app/packages/client && sed -n 160,172p src/ui/a.test.tsx)",
    "  ⎿  160:    onData(fn) {",
    "",
    "● Update(~/workspace/app/packages/client/src/ui/a.test.tsx)",
    "  ⎿  Added 3 lines",
    "",
    "● Read 1 file (ctrl+o to expand)",
    "",
    "● Build, lint, and tests all pass. Committing next.",
    "",
    "● Bash(git commit -q -m done)",
    "",
    "❯ ",
  ];
  const items: ConversationItem[] = [
    prompt("Links look clickable but do nothing. Any concerns?"),
    tool("git grep -n onSelectionChange"),
    { kind: "tool_result", text: "src/ui/a.ts:12" },
    reply("I looked into it. **Both links can be fixed**: …"),
    prompt("1 OK\n2 A"),
    tool(
      'cd ../app/packages/client && grep -n -E "onSelectionChange|copyText" src/ui/a.ts',
    ),
    { kind: "tool_result", text: "12:  term.onSelectionChange(scheduleCopy)," },
    tool("cd ../app/packages/client && sed -n 160,172p src/ui/a.test.tsx"),
    { kind: "tool_use", tool: "Read", text: "/app/src/ui/a.ts" },
    reply("Build, lint, and tests all pass. Committing next."),
    tool("git commit -q -m done"),
  ];

  it("is the first reply drawn after the tool calls, so nothing before it is left out", () => {
    const needles = seamNeedles(rows);
    expect(needles).toEqual(["Build,lint,andtestsallpass.Committingnex"]);
    const seam = seamIndex(items, needles);
    expect(seam).toBe(9);
    const older = items.slice(0, seam ?? items.length).map((i) => i.text);
    expect(older).toContain("1 OK\n2 A");
    expect(older).toContain("I looked into it. **Both links can be fixed**: …");
  });

  it("does not take a reply too short to tell apart as the seam", () => {
    expect(seamNeedles([BANNER, "● OK.", "● Done, all set now."])).toEqual([
      "Done,allsetnow.",
    ]);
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
