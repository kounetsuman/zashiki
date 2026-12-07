import { Terminal } from "@xterm/xterm";
import { describe, expect, it } from "vitest";
import { showsProgramWiderThanView } from "./terminal-wrap-mismatch.js";

const RULE = "─";

function written(term: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => term.write(data, resolve));
}

describe("showsProgramWiderThanView", () => {
  it("is true when a rule drawn wider than the view wraps onto the next row", async () => {
    const term = new Terminal({ cols: 20, rows: 6 });
    await written(term, `${RULE.repeat(24)}\r\n> \r\n`);
    expect(showsProgramWiderThanView(term)).toBe(true);
  });

  it("is false when the rule fits the view", async () => {
    const term = new Terminal({ cols: 20, rows: 6 });
    await written(term, `${RULE.repeat(20)}\r\n> \r\n${RULE.repeat(20)}\r\n`);
    expect(showsProgramWiderThanView(term)).toBe(false);
  });

  it("is false for ordinary text that wraps, such as a long shell line", async () => {
    const term = new Terminal({ cols: 20, rows: 6 });
    await written(term, `${"a".repeat(30)}\r\n$ `);
    expect(showsProgramWiderThanView(term)).toBe(false);
  });

  it("is false once the screen is cleared and redrawn at the view's width", async () => {
    const term = new Terminal({ cols: 20, rows: 6 });
    await written(term, `${RULE.repeat(24)}\r\n`);
    await written(term, `\x1b[H\x1b[2J${RULE.repeat(20)}\r\n> `);
    expect(showsProgramWiderThanView(term)).toBe(false);
  });

  it("looks only at the live screen, not at rows scrolled into history", async () => {
    const term = new Terminal({ cols: 20, rows: 4, scrollback: 100 });
    await written(term, `${RULE.repeat(24)}\r\n`);
    await written(term, "1\r\n2\r\n3\r\n4\r\n5\r\n");
    expect(showsProgramWiderThanView(term)).toBe(false);
  });
});
