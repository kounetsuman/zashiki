import type { ConversationItem } from "@zashiki/shared";

const BANNER = /Claude Code v\d/;
const REPLY_BULLETS = ["⏺", "●"];
const PROMPT_MARKERS = [">", "❯"];
const TOOL_HEADER = /^[\w.:-]+\(/;
/** A run of tool calls folded into one line, such as `Read 1 file (ctrl+o to expand)`. */
const FOLDED_TOOLS = /\(ctrl\+o to expand\)\s*$/;
const MARKDOWN_MARKS = /[\s*`#_~]/g;
const NEEDLE_CHARS = 40;
/** Shorter messages (`OK.`) match only one that says the same and no more. */
const MIN_NEEDLE_CHARS = 8;
const MAX_NEEDLES = 5;
/** Enough of a message to hold a needle once its spaces and marks are dropped. */
const COMPARED_CHARS = 400;

export function normalizeForSeam(text: string): string {
  return text.replace(MARKDOWN_MARKS, "");
}

function messageStart(row: string): string | null {
  const marker = [...REPLY_BULLETS, ...PROMPT_MARKERS].find((m) =>
    row.startsWith(`${m} `),
  );
  if (marker === undefined) return null;
  const rest = row.slice(marker.length + 1);
  if (
    REPLY_BULLETS.includes(marker) &&
    (TOOL_HEADER.test(rest) || FOLDED_TOOLS.test(rest))
  )
    return null;
  return rest;
}

/**
 * The starts of the messages Claude Code drew below its banner nearest the top, first drawn first,
 * normalised for `findSeam`. A message continues on the indented rows below its first one.
 */
export function seamNeedles(rows: readonly string[]): string[] {
  const banner = rows.findIndex((row) => BANNER.test(row));
  if (banner === -1) return [];
  const needles: string[] = [];
  for (
    let i = banner + 1;
    i < rows.length && needles.length < MAX_NEEDLES;
    i++
  ) {
    const start = messageStart(rows[i] ?? "");
    if (start === null) continue;
    let text = start;
    for (let j = i + 1; j < rows.length && rows[j]?.startsWith("  "); j++) {
      text += rows[j];
    }
    const needle = normalizeForSeam(text).slice(0, NEEDLE_CHARS);
    if (needle !== "") needles.push(needle);
  }
  return needles;
}

function startsLike(message: string, needle: string): boolean {
  return needle.length < MIN_NEEDLE_CHARS
    ? message === needle
    : message.startsWith(needle);
}

/** Where the conversation meets the terminal, and how many of its messages follow there in order. */
export interface Seam {
  index: number;
  matched: number;
}

/**
 * The place in `items` that the most of `needles` follow in order from, the newest of equals: a
 * message alone can start like an older one (a prompt sent again, a URL). Null when none matches.
 */
export function findSeam(
  items: readonly ConversationItem[],
  needles: readonly string[],
): Seam | null {
  const messages = items.flatMap((item, index) =>
    item.kind === "prompt" || item.kind === "assistant_text"
      ? [{ index, text: normalizeForSeam(item.text.slice(0, COMPARED_CHARS)) }]
      : [],
  );
  let best: Seam | null = null;
  for (let first = 0; first < needles.length; first++) {
    for (let at = messages.length - 1; at >= 0; at--) {
      if (!startsLike(messages[at]?.text ?? "", needles[first] ?? "")) continue;
      let matched = 0;
      let next = at;
      for (const needle of needles.slice(first)) {
        const found = messages.findIndex(
          (m, i) => i >= next && startsLike(m.text, needle),
        );
        if (found === -1) continue;
        matched++;
        next = found + 1;
      }
      if (best === null || matched > best.matched)
        best = { index: messages[at]?.index ?? 0, matched };
    }
  }
  return best;
}
