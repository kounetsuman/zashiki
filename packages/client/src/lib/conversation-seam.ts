import type { ConversationItem } from "@zashiki/shared";

const BANNER = /Claude Code v\d/;
const REPLY_BULLETS = ["⏺", "●"];
const PROMPT_MARKERS = [">", "❯"];
const TOOL_HEADER = /^[\w.:-]+\(/;
const MARKDOWN_MARKS = /[\s*`#_~]/g;
const NEEDLE_CHARS = 40;
const MAX_NEEDLES = 5;

export function normalizeForSeam(text: string): string {
  return text.replace(MARKDOWN_MARKS, "");
}

function messageStart(row: string): string | null {
  const marker = [...REPLY_BULLETS, ...PROMPT_MARKERS].find((m) =>
    row.startsWith(`${m} `),
  );
  if (marker === undefined) return null;
  const rest = row.slice(marker.length + 1);
  if (REPLY_BULLETS.includes(marker) && TOOL_HEADER.test(rest)) return null;
  return rest;
}

/**
 * The starts of the messages Claude Code drew below its banner nearest the top, first drawn first,
 * normalised for `seamIndex`. A message continues on the indented rows below its first one.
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

/**
 * Where the conversation meets the terminal: the newest prompt or reply that starts like the first
 * needle any item matches, or null when none does.
 */
export function seamIndex(
  items: readonly ConversationItem[],
  needles: readonly string[],
): number | null {
  for (const needle of needles) {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item?.kind !== "prompt" && item?.kind !== "assistant_text") continue;
      if (normalizeForSeam(item.text).startsWith(needle)) return i;
    }
  }
  return null;
}
