import { Terminal } from "@xterm/xterm";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  copyTextOfSelection,
  isCmdClick,
  terminalLinkHandler,
  trackLinkTargets,
  wrappedLinkOf,
} from "./terminal-links.js";

const URL_A =
  "https://example.com/pull/1/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const URL_B =
  "https://example.com/issues/2/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function click(
  mods: Partial<
    Pick<MouseEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">
  >,
): MouseEvent {
  return {
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  } as MouseEvent;
}

/** How Claude Code prints a link it wraps: each row is its own OSC 8 link to the full URL, then a hard break and an indent. */
function wrappedLink(uri: string, width: number, indent = "  "): string {
  const rows: string[] = [];
  for (let i = 0; i < uri.length; i += width)
    rows.push(uri.slice(i, i + width));
  return rows
    .map((row) => `${indent}\x1b]8;;${uri}\x07${row}\x1b]8;;\x07 `)
    .join("\r\n");
}

describe("terminalLinkHandler", () => {
  const range = { start: { x: 1, y: 1 }, end: { x: 2, y: 1 } };
  const handler = () => {
    const open = vi.fn();
    const copy = vi.fn();
    return { open, copy, handler: terminalLinkHandler(open, copy) };
  };

  it("opens the link on Cmd+click", () => {
    const h = handler();
    h.handler.activate(click({ metaKey: true }), URL_A, range);
    expect(h.open).toHaveBeenCalledWith(URL_A);
    expect(h.copy).not.toHaveBeenCalled();
  });

  it("copies where the link points on Cmd+Shift+click, without opening it", () => {
    const h = handler();
    h.handler.activate(click({ metaKey: true, shiftKey: true }), URL_A, range);
    expect(h.copy).toHaveBeenCalledWith(URL_A);
    expect(h.open).not.toHaveBeenCalled();
  });

  it.each([
    ["a plain click", {}],
    ["Ctrl+click", { ctrlKey: true }],
    ["Cmd+Option+click", { metaKey: true, altKey: true }],
    ["Shift+click", { shiftKey: true }],
  ])("neither opens nor copies the link on %s", (_label, mods) => {
    const h = handler();
    h.handler.activate(click(mods), URL_A, range);
    expect(h.open).not.toHaveBeenCalled();
    expect(h.copy).not.toHaveBeenCalled();
  });
});

describe("isCmdClick", () => {
  it("is true only for Cmd with no other modifier", () => {
    expect(isCmdClick(click({ metaKey: true }))).toBe(true);
    expect(isCmdClick(click({ metaKey: true, shiftKey: true }))).toBe(false);
    expect(isCmdClick(click({}))).toBe(false);
  });
});

describe("wrappedLinkOf", () => {
  const wrapped = `  ${URL_A.slice(0, 40)} \n  ${URL_A.slice(40)}`;

  it("returns the full URL for a multi-row selection of the wrapped link", () => {
    expect(wrappedLinkOf(wrapped, [URL_B, URL_A])).toBe(URL_A);
  });

  it("returns the full URL when the selection stops short of the link's end", () => {
    expect(
      wrappedLinkOf(`  ${URL_A.slice(0, 40)} \n  ${URL_A.slice(40, 50)}`, [
        URL_A,
      ]),
    ).toBe(URL_A);
  });

  it("ignores the empty row a drag started past the end of the row above begins with", () => {
    expect(wrappedLinkOf(`\n${wrapped}`, [URL_A])).toBe(URL_A);
  });

  it("ignores the empty row a whole-line selection ends with", () => {
    expect(wrappedLinkOf(`${wrapped}\n`, [URL_A])).toBe(URL_A);
  });

  it("accepts the CRLF row break xterm uses on Windows", () => {
    expect(wrappedLinkOf(wrapped.replaceAll("\n", "\r\n"), [URL_A])).toBe(
      URL_A,
    );
  });

  it.each([
    ["a single-row selection, even inside a link", URL_A.slice(0, 40), [URL_A]],
    [
      "text before the link on the first row",
      `see: ${URL_A.slice(0, 40)}\n  ${URL_A.slice(40)}`,
      [URL_A],
    ],
    [
      "a selection spanning two different links",
      `${URL_A}\n${URL_B}`,
      [URL_A, URL_B],
    ],
    ["text that matches no link", "first line\n  second line", [URL_A]],
    ["no link seen yet", wrapped, []],
    ["only whitespace", "  \n  ", [URL_A]],
    [
      "the middle of a link whose query holds another URL",
      "redirect_uri=https://b.exa\n  mple/x/yy",
      ["https://a.example/cb?redirect_uri=https://b.example/x/yyyy"],
    ],
    [
      "a selection starting inside the scheme",
      "tps://example.com/pull/1/aa\n  aaaa",
      [URL_A],
    ],
    [
      "a selection starting after the scheme",
      `${URL_A.slice(30, 40)}\n  ${URL_A.slice(40, 50)}`,
      [URL_A],
    ],
    ["short words that happen to sit inside a link", "example\ncom", [URL_A]],
    [
      "rows split by a blank row",
      `${URL_A.slice(0, 40)}\n\n${URL_A.slice(40)}`,
      [URL_A],
    ],
  ])("returns null for %s", (_label, selection, uris) => {
    expect(wrappedLinkOf(selection, uris)).toBeNull();
  });

  it("prefers the link the selection spells out in full over longer links it starts", () => {
    const longer = `${URL_A}2`;
    expect(wrappedLinkOf(wrapped, [longer, URL_A])).toBe(URL_A);
  });

  it("returns null when the selection fits more than one link (ambiguous)", () => {
    const longer = `${URL_A}/more`;
    const start = `${URL_A.slice(0, 40)}\n  ${URL_A.slice(40, 50)}`;
    expect(wrappedLinkOf(start, [URL_A, longer])).toBeNull();
  });
});

describe("trackLinkTargets on a real terminal", () => {
  let term: Terminal | null = null;
  afterEach(() => {
    term?.dispose();
    term = null;
  });

  function write(t: Terminal, data: string): Promise<void> {
    return new Promise((resolve) => t.write(data, resolve));
  }

  /** What a selection of these buffer rows copies: xterm joins rows that were not soft-wrapped with a line break. */
  function rowsText(t: Terminal, from: number, to: number): string {
    const out: string[] = [];
    for (let y = from; y <= to; y++)
      out.push(t.buffer.active.getLine(y)?.translateToString(false) ?? "");
    return out.join("\n");
  }

  function selecting(text: string): Pick<Terminal, "getSelection"> {
    return { getSelection: () => text };
  }

  it("copies the full URL when the wrapped rows of a link are selected", async () => {
    term = new Terminal({ cols: 50, rows: 10, allowProposedApi: true });
    const links = trackLinkTargets(term);
    await write(term, `${wrappedLink(URL_A, 40)}\r\n`);
    const rows = Math.ceil(URL_A.length / 40);

    expect(
      copyTextOfSelection(selecting(rowsText(term, 0, rows - 1)), links),
    ).toBe(URL_A);
    links.dispose();
  });

  it("keeps the selection as-is when it is not inside a link", async () => {
    term = new Terminal({ cols: 50, rows: 10, allowProposedApi: true });
    const links = trackLinkTargets(term);
    await write(
      term,
      `${wrappedLink(URL_A, 40)}\r\nplain one\r\nplain two\r\n`,
    );
    const rows = Math.ceil(URL_A.length / 40);
    const text = rowsText(term, rows, rows + 1);

    expect(copyTextOfSelection(selecting(text), links)).toBe(text);
    links.dispose();
  });

  it("forgets links after dispose", async () => {
    term = new Terminal({ cols: 50, rows: 10, allowProposedApi: true });
    const links = trackLinkTargets(term);
    links.dispose();
    await write(term, `${wrappedLink(URL_A, 40)}\r\n`);
    const text = rowsText(term, 0, 1);

    expect(copyTextOfSelection(selecting(text), links)).toBe(text);
  });

  it("keeps only the most recent links", async () => {
    term = new Terminal({ cols: 50, rows: 10, allowProposedApi: true });
    const links = trackLinkTargets(term, 2);
    await write(
      term,
      `\x1b]8;;${URL_A}\x07a\x1b]8;;\x07\x1b]8;;https://example.com/x\x07x\x1b]8;;\x07\x1b]8;;https://example.com/y\x07y\x1b]8;;\x07`,
    );

    expect([...links.uris()]).toEqual([
      "https://example.com/x",
      "https://example.com/y",
    ]);
    links.dispose();
  });

  it("ignores an OSC 8 sequence without the separator xterm requires", async () => {
    term = new Terminal({ cols: 50, rows: 10, allowProposedApi: true });
    const links = trackLinkTargets(term);
    await write(term, `\x1b]8;${URL_B}\x07b`);

    expect([...links.uris()]).toEqual([]);
    links.dispose();
  });

  it("reads the URI after the parameters of an OSC 8 sequence", async () => {
    term = new Terminal({ cols: 50, rows: 10, allowProposedApi: true });
    const links = trackLinkTargets(term);
    await write(term, `\x1b]8;id=7;${URL_B}\x1b\\b\x1b]8;;\x1b\\`);

    expect([...links.uris()]).toEqual([URL_B]);
    links.dispose();
  });
});
