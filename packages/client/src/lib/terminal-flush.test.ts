import { Terminal } from "@xterm/xterm";
import { afterEach, describe, expect, it } from "vitest";
import { flushWrites, unparsedWrites } from "./terminal-flush.js";

describe("unparsedWrites", () => {
  let term: Terminal | null = null;
  afterEach(() => {
    term?.dispose();
    term = null;
  });

  it("counts the writes xterm holds until it parses them", () => {
    term = new Terminal({ cols: 20, rows: 5 });
    expect(unparsedWrites(term)).toBe(0);
    term.write("a");
    term.write("b");
    expect(unparsedWrites(term)).toBe(2);
    flushWrites(term);
    expect(unparsedWrites(term)).toBe(0);
  });

  it("does not tell for a terminal without xterm's internals", () => {
    expect(unparsedWrites({})).toBeUndefined();
  });
});
