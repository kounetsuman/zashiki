/**
 * The placeholders Claude Code leaves in its prompt for a paste — `[Image #2]` for an image pasted
 * with Ctrl+V, `[Pasted text #1 +48 lines]` for a long text — and what zashiki saw being pasted
 * under each one, so hovering a placeholder can show its content.
 */

export type PastePlaceholder =
  | { kind: "image"; number: number; text: string; start: number; end: number }
  | {
      kind: "text";
      number: number;
      lines: number;
      text: string;
      start: number;
      end: number;
    };

export interface PastedImage {
  kind: "image";
  url: string;
  bytes: number;
}

export interface PastedText {
  kind: "text";
  text: string;
  lines: number;
}

export type PastedContent = PastedImage | PastedText;

const PLACEHOLDER =
  /\[Image #(\d+)\]|\[Pasted text #(\d+)(?: \+(\d+) lines?)?\]/g;

/** Every placeholder in a line of terminal text, with its `[start, end)` string offsets. */
export function findPastePlaceholders(line: string): PastePlaceholder[] {
  const found: PastePlaceholder[] = [];
  for (const m of line.matchAll(PLACEHOLDER)) {
    const start = m.index;
    const end = start + m[0].length;
    if (m[1] !== undefined) {
      found.push({
        kind: "image",
        number: Number(m[1]),
        text: m[0],
        start,
        end,
      });
    } else {
      found.push({
        kind: "text",
        number: Number(m[2]),
        lines: Number(m[3] ?? 0),
        text: m[0],
        start,
        end,
      });
    }
  }
  return found;
}

export type PlaceholderCounts = Map<string, number>;

/** How many times each placeholder appears on the screen, to tell later which one a paste added. */
export function countPlaceholders(
  screen: readonly string[],
): PlaceholderCounts {
  const counts: PlaceholderCounts = new Map();
  for (const line of screen) {
    for (const p of findPastePlaceholders(line)) {
      counts.set(p.text, (counts.get(p.text) ?? 0) + 1);
    }
  }
  return counts;
}

/** The placeholders that appear more often on the screen now than in `before`. */
export function appearedPlaceholders(
  before: PlaceholderCounts,
  screen: readonly string[],
): PastePlaceholder[] {
  const remaining = new Map(before);
  const appeared: PastePlaceholder[] = [];
  for (const line of screen) {
    for (const p of findPastePlaceholders(line)) {
      const left = remaining.get(p.text) ?? 0;
      if (left > 0) remaining.set(p.text, left - 1);
      else appeared.push(p);
    }
  }
  return appeared;
}

/** The text a paste carries with its line breaks as `\n`. */
export function normalizePastedText(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** The pasted text as the preview lists it: without the trailing line breaks that make no line. */
export function previewedPastedText(text: string): string {
  return normalizePastedText(text).replace(/\n+$/, "");
}

/**
 * The line counts Claude Code may print as `+M lines` for this paste: its line breaks, with and
 * without the trailing ones it may trim.
 */
export function pastedLineCounts(text: string): number[] {
  const normalized = normalizePastedText(text);
  const breaks = (s: string): number => s.split("\n").length - 1;
  const counts = [breaks(normalized), breaks(normalized.replace(/\n+$/, ""))];
  return [...new Set(counts)];
}

const MAX_ENTRIES = 60;

/**
 * What was pasted under each placeholder, per Cockpit Terminal. A placeholder number reused by a
 * later paste takes the newer content, and past the cap the oldest paste of any terminal goes. An
 * image's object URL is revoked once it is replaced or dropped.
 */
export class PasteStore {
  private readonly entries = new Map<string, PastedContent>();

  constructor(private readonly revoke: (url: string) => void) {}

  set(
    cockpitTerminalId: string,
    placeholder: Pick<PastePlaceholder, "kind" | "number">,
    content: PastedContent,
  ): void {
    const key = keyOf(cockpitTerminalId, placeholder);
    this.drop(key);
    this.entries.set(key, content);
    while (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.drop(oldest);
    }
  }

  /** The content pasted under this placeholder; a text whose line count differs is not the one shown. */
  get(
    cockpitTerminalId: string,
    placeholder: PastePlaceholder,
  ): PastedContent | undefined {
    const content = this.entries.get(keyOf(cockpitTerminalId, placeholder));
    if (!content) return undefined;
    if (
      placeholder.kind === "text" &&
      (content.kind !== "text" || content.lines !== placeholder.lines)
    ) {
      return undefined;
    }
    return content;
  }

  clear(): void {
    for (const key of [...this.entries.keys()]) this.drop(key);
  }

  private drop(key: string): void {
    const old = this.entries.get(key);
    if (old?.kind === "image") this.revoke(old.url);
    this.entries.delete(key);
  }
}

function keyOf(
  cockpitTerminalId: string,
  p: Pick<PastePlaceholder, "kind" | "number">,
): string {
  return JSON.stringify([cockpitTerminalId, p.kind, p.number]);
}
