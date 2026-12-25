import type { ILinkHandler, Terminal } from "@xterm/xterm";

const OSC_HYPERLINK = 8;
const DEFAULT_LINK_TARGET_LIMIT = 2_000;

type Modifiers = Pick<
  MouseEvent,
  "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
>;

export const isCmdClick = (e: Modifiers): boolean =>
  e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;

const isCmdShiftClick = (e: Modifiers): boolean =>
  e.metaKey && e.shiftKey && !e.ctrlKey && !e.altKey;

/**
 * Opens a link on Cmd+click and copies where it points on Cmd+Shift+click, so clicking the terminal
 * to type never sends you to the browser.
 */
export function terminalLinkHandler(
  open: (uri: string) => void,
  copy: (uri: string) => void,
): ILinkHandler {
  return {
    activate: (event, uri) => {
      if (isCmdClick(event)) open(uri);
      else if (isCmdShiftClick(event)) copy(uri);
    },
  };
}

export interface LinkTargets {
  uris(): Iterable<string>;
  dispose(): void;
}

/** Remembers the targets of the most recent OSC 8 links the terminal printed, without changing how they render. */
export function trackLinkTargets(
  term: Terminal,
  limit = DEFAULT_LINK_TARGET_LIMIT,
): LinkTargets {
  const seen = new Set<string>();
  const handler = term.parser.registerOscHandler(OSC_HYPERLINK, (data) => {
    const paramsEnd = data.indexOf(";");
    const uri = paramsEnd === -1 ? "" : data.slice(paramsEnd + 1);
    if (uri) {
      seen.delete(uri);
      seen.add(uri);
      if (seen.size > limit) seen.delete(seen.values().next().value as string);
    }
    return false;
  });
  return {
    uris: () => seen,
    dispose: () => {
      handler.dispose();
      seen.clear();
    },
  };
}

/**
 * The full URL behind a selection of a link that was wrapped onto several rows with real line
 * breaks (Claude Code wraps that way, indenting each row). Null unless the selection spans rows
 * with no blank one between them (a drag may start or end on an empty row) and, with each row's
 * surrounding whitespace dropped, is a known link target or the start of exactly one.
 */
export function wrappedLinkOf(
  selection: string,
  uris: Iterable<string>,
): string | null {
  const rows = selection.split(/\r?\n/).map((row) => row.trim());
  if (rows.at(-1) === "") rows.pop();
  if (rows[0] === "") rows.shift();
  if (rows.length < 2 || rows.includes("")) return null;
  const joined = rows.join("");
  if (!joined.includes("://")) return null;
  const matches = new Set<string>();
  for (const uri of uris) {
    if (uri === joined) return uri;
    if (uri.startsWith(joined)) matches.add(uri);
  }
  return matches.size === 1 ? ([...matches][0] as string) : null;
}

export function copyTextOfSelection(
  term: Pick<Terminal, "getSelection">,
  links: LinkTargets,
): string {
  const selection = term.getSelection();
  return wrappedLinkOf(selection, links.uris()) ?? selection;
}
