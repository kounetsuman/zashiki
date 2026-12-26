/**
 * One help item = one markdown file. The pure logic needed for display
 * (extracting title/order, search filtering, block decomposition of lightweight markdown)
 * is gathered here and guarded by Vitest. Rendering (React) is a thin layer on the HelpModal side.
 */

export interface HelpTopic {
  /** The slug from the filename with the numeric prefix and extension removed. */
  id: string;
  /** Display order (the leading number in the filename; sent to the end if absent). */
  order: number;
  /** The leading `# ` heading (falls back to the id if absent). */
  title: string;
  /** The body with the leading h1 removed. */
  body: string;
}

/** `content/03-session-list.md` -> { id:"session-list", order:3 }. */
function idAndOrderFromPath(path: string): { id: string; order: number } {
  const file = path.split("/").pop() ?? path;
  const base = file.replace(/\.md$/i, "");
  const m = base.match(/^(\d+)[-_](.+)$/);
  if (m) return { id: m[2] ?? base, order: Number(m[1]) };
  return { id: base, order: Number.POSITIVE_INFINITY };
}

/**
 * Decomposes one file's raw text into a HelpTopic. **Only when the first non-empty line is an h1**
 * is it used as the title and removed from the body (a `# ` mid-body is not promoted to the title).
 */
export function parseHelpTopic(path: string, raw: string): HelpTopic {
  const { id, order } = idAndOrderFromPath(path);
  const normalized = raw.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  let idx = 0;
  while (idx < lines.length && (lines[idx] ?? "").trim() === "") idx++;
  const h1 = (lines[idx] ?? "").match(/^#\s+(.+?)\s*$/);
  if (h1) {
    return {
      id,
      order,
      title: h1[1] ?? id,
      body: lines
        .slice(idx + 1)
        .join("\n")
        .trim(),
    };
  }
  return { id, order, title: id, body: normalized.trim() };
}

/** Sort by order ascending, then (for ties) by title. */
export function sortTopics(topics: readonly HelpTopic[]): HelpTopic[] {
  return [...topics].sort(
    (a, b) => a.order - b.order || a.title.localeCompare(b.title),
  );
}

/** A category definition (display-name key, member topic id list; display order is the array order). */
export interface HelpCategoryDef {
  id: string;
  titleKey: string;
  /** The topic ids belonging to this category, in display order. */
  topicIds: readonly string[];
}

/** One category after grouping (for display). */
export interface HelpCategory {
  id: string;
  titleKey: string;
  topics: HelpTopic[];
}

/**
 * Bundles topics in the order of the category definitions. Within a category, order follows
 * `topicIds`, and empty categories are not returned. Topics belonging to no definition fall
 * into the trailing "Other" (`fallbackTitleKey`) in order->title order (so nothing is dropped).
 * If the same id appears in multiple categories, **the first category wins** and it is not duplicated.
 */
export function groupTopics(
  topics: readonly HelpTopic[],
  defs: readonly HelpCategoryDef[],
  fallbackTitleKey = "help.category.other",
): HelpCategory[] {
  const byId = new Map(topics.map((t) => [t.id, t]));
  const assigned = new Set<string>();
  const groups: HelpCategory[] = [];

  for (const def of defs) {
    const picked: HelpTopic[] = [];
    for (const id of def.topicIds) {
      const t = byId.get(id);
      if (t && !assigned.has(id)) {
        picked.push(t);
        assigned.add(id);
      }
    }
    if (picked.length > 0) {
      groups.push({ id: def.id, titleKey: def.titleKey, topics: picked });
    }
  }

  const leftover = topics.filter((t) => !assigned.has(t.id));
  if (leftover.length > 0) {
    groups.push({
      id: "other",
      titleKey: fallbackTitleKey,
      topics: sortTopics(leftover),
    });
  }
  return groups;
}

function withoutClipLines(body: string): string {
  return body
    .split("\n")
    .filter((line) => !CLIP_LINE.test(line))
    .join("\n");
}

/** Returns only items whose title or body contains query (case-insensitive; an empty query returns all). */
export function filterTopics(
  topics: readonly HelpTopic[],
  query: string,
): HelpTopic[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [...topics];
  return topics.filter(
    (t) =>
      t.title.toLowerCase().includes(q) ||
      withoutClipLines(t.body).toLowerCase().includes(q),
  );
}

/** One slice of a highlighted string: consecutive text, flagged when it is a query occurrence. */
export interface HighlightSegment {
  text: string;
  match: boolean;
}

/** Splits `text` into consecutive segments, flagging each case-insensitive occurrence of `query` (a blank query yields one unmarked segment). */
export function splitHighlight(
  text: string,
  query: string,
): HighlightSegment[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [{ text, match: false }];
  const lower = text.toLowerCase();
  const segments: HighlightSegment[] = [];
  let from = 0;
  for (;;) {
    const at = lower.indexOf(q, from);
    if (at < 0) {
      if (from < text.length)
        segments.push({ text: text.slice(from), match: false });
      break;
    }
    if (at > from) segments.push({ text: text.slice(from, at), match: false });
    segments.push({ text: text.slice(at, at + q.length), match: true });
    from = at + q.length;
  }
  return segments;
}

// ---- Lightweight markdown (a minimal subset for our own authored content) ----

export type InlineSpan =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  /** `:icon:<name>:` — an icon drawn exactly as the app draws it, looked up by name. */
  | { kind: "icon"; name: string };

/** A table cell is a run of inline spans; an empty cell is an empty run. */
export type TableRow = InlineSpan[][];

export type MarkdownBlock =
  | { kind: "heading"; level: 1 | 2; spans: InlineSpan[] }
  | { kind: "paragraph"; spans: InlineSpan[] }
  | { kind: "list"; items: InlineSpan[][] }
  | { kind: "table"; header: TableRow; rows: TableRow[] }
  | { kind: "code"; text: string }
  /** A line holding only `:clip:<name>:` — a looping demo clip from `site/media/`. */
  | { kind: "clip"; name: string };

const CLIP_LINE = /^\s*:clip:([a-z0-9-]+):\s*$/;

const ICON_TOKEN = /:icon:([a-z_]+):/g;

function pushTextWithIcons(spans: InlineSpan[], text: string): void {
  let from = 0;
  for (const m of text.matchAll(ICON_TOKEN)) {
    if (m.index > from)
      spans.push({ kind: "text", text: text.slice(from, m.index) });
    spans.push({ kind: "icon", name: m[1] ?? "" });
    from = m.index + m[0].length;
  }
  if (from < text.length) spans.push({ kind: "text", text: text.slice(from) });
}

/** Splits backtick-wrapped spans into code, `:icon:<name>:` tokens into icons, and the rest into text. */
export function parseInline(text: string): InlineSpan[] {
  const spans: InlineSpan[] = [];
  let rest = text;
  for (;;) {
    const open = rest.indexOf("`");
    if (open < 0) {
      pushTextWithIcons(spans, rest);
      break;
    }
    const close = rest.indexOf("`", open + 1);
    if (close < 0) {
      pushTextWithIcons(spans, rest);
      break;
    }
    pushTextWithIcons(spans, rest.slice(0, open));
    spans.push({ kind: "code", text: rest.slice(open + 1, close) });
    rest = rest.slice(close + 1);
  }
  return spans;
}

const TABLE_LINE = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR = /^\s*\|(\s*:?-+:?\s*\|)+\s*$/;

function parseTableRow(line: string): TableRow {
  return line
    .trim()
    .slice(1, -1)
    .split("|")
    .map((cell) => parseInline(cell.trim()));
}

/**
 * Turns the body into a block sequence of paragraphs, headings (#/##), list items (- ), pipe tables, fenced code (```), and clip lines.
 * Consecutive plain lines merge into one paragraph (newlines become spaces).
 */
export function parseMarkdownBlocks(body: string): MarkdownBlock[] {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let para: string[] = [];
  let list: string[] = [];

  const flushPara = (): void => {
    if (para.length > 0) {
      blocks.push({ kind: "paragraph", spans: parseInline(para.join(" ")) });
      para = [];
    }
  };
  const flushList = (): void => {
    if (list.length > 0) {
      blocks.push({ kind: "list", items: list.map(parseInline) });
      list = [];
    }
  };
  const flushAll = (): void => {
    flushPara();
    flushList();
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trimStart().startsWith("```")) {
      flushAll();
      const code: string[] = [];
      i++;
      while (
        i < lines.length &&
        !(lines[i] ?? "").trimStart().startsWith("```")
      ) {
        code.push(lines[i] ?? "");
        i++;
      }
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    if (TABLE_LINE.test(line) && TABLE_SEPARATOR.test(lines[i + 1] ?? "")) {
      flushAll();
      const header = parseTableRow(line);
      const rows: TableRow[] = [];
      i += 2;
      while (i < lines.length && TABLE_LINE.test(lines[i] ?? "")) {
        rows.push(parseTableRow(lines[i] ?? ""));
        i++;
      }
      i--;
      blocks.push({ kind: "table", header, rows });
      continue;
    }
    const clip = line.match(CLIP_LINE);
    if (clip) {
      flushAll();
      blocks.push({ kind: "clip", name: clip[1] ?? "" });
      continue;
    }
    const h = line.match(/^(#{1,2})\s+(.+?)\s*$/);
    if (h) {
      flushAll();
      blocks.push({
        kind: "heading",
        level: (h[1] ?? "#").length === 2 ? 2 : 1,
        spans: parseInline(h[2] ?? ""),
      });
      continue;
    }
    const li = line.match(/^\s*[-*]\s+(.+?)\s*$/);
    if (li) {
      flushPara();
      list.push(li[1] ?? "");
      continue;
    }
    if (line.trim() === "") {
      flushAll();
      continue;
    }
    flushList();
    para.push(line.trim());
  }
  flushAll();
  return blocks;
}
