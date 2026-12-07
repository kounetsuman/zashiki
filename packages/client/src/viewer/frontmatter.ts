export interface FrontmatterProperty {
  key: string;
  value: string | string[];
}

/**
 * The leading YAML block of a Markdown file. Only flat `key: value` lines and lists are read as
 * properties; a block using any other YAML (nested maps, multi-line strings) is kept as raw text.
 */
export type Frontmatter =
  | { kind: "properties"; properties: FrontmatterProperty[] }
  | { kind: "raw"; text: string };

const OPEN_FENCE = /^\uFEFF?---[ \t]*\r?\n/;
const CLOSE_FENCE = /^(?:---|\.\.\.)[ \t]*$/;
const KEY_LINE = /^([^\s#:][^:]*?):(?:[ \t]+(.*))?$/;
const LIST_ITEM = /^[ \t]*-[ \t]+(.*)$/;

function unquote(text: string): string {
  const trimmed = text.trim();
  const quote = trimmed[0];
  if (
    trimmed.length >= 2 &&
    (quote === '"' || quote === "'") &&
    trimmed.endsWith(quote)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

const FLOW_ITEM = /\s*(?:"([^"]*)"|'([^']*)'|((?:[^,"'\s][^,]*?)?))\s*(,|$)/y;

/** The items of a `[a, "b, c"]` list, or null when it cannot be split. */
function flowListItems(inner: string): string[] | null {
  if (inner.trim() === "") return [];
  const items: string[] = [];
  FLOW_ITEM.lastIndex = 0;
  while (FLOW_ITEM.lastIndex < inner.length) {
    const match = FLOW_ITEM.exec(inner);
    if (match === null) return null;
    items.push(match[1] ?? match[2] ?? match[3] ?? "");
    if (match[4] === "") break;
  }
  return FLOW_ITEM.lastIndex >= inner.length ? items : null;
}

/** A value read as a string or a flow list, or null when it uses YAML this reader does not. */
const QUOTED_WITH_COMMENT = /^("[^"]*"|'[^']*'|\[.*\])\s+#.*$/;

function withoutComment(raw: string): string {
  const quoted = QUOTED_WITH_COMMENT.exec(raw);
  if (quoted !== null) return quoted[1] ?? "";
  if (/^["'[]/.test(raw)) return raw;
  return raw.replace(/(?:^|\s+)#.*$/, "");
}

function readValue(raw: string): string | string[] | null {
  const trimmed = withoutComment(raw.trim()).trim();
  if (trimmed.startsWith("{") || /^[^"'[].*?:(?:\s|$)/.test(trimmed))
    return null;
  if (trimmed.startsWith("[") && trimmed.endsWith("]"))
    return flowListItems(trimmed.slice(1, -1));
  return unquote(trimmed);
}

function readProperties(
  lines: readonly string[],
): FrontmatterProperty[] | null {
  const properties: FrontmatterProperty[] = [];
  for (const line of lines) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const item = LIST_ITEM.exec(line);
    const last = properties.at(-1);
    if (item !== null) {
      if (
        last === undefined ||
        (last.value !== "" && !Array.isArray(last.value))
      )
        return null;
      const value = readValue(item[1] ?? "");
      if (typeof value !== "string") return null;
      last.value = [...(Array.isArray(last.value) ? last.value : []), value];
      continue;
    }
    const pair = KEY_LINE.exec(line);
    if (pair === null) return null;
    const raw = pair[2] ?? "";
    const value = readValue(raw);
    if (value === null) return null;
    properties.push({ key: (pair[1] ?? "").trim(), value });
  }
  return properties;
}

export function splitFrontmatter(source: string): {
  frontmatter: Frontmatter | null;
  body: string;
} {
  const open = OPEN_FENCE.exec(source);
  if (open === null) return { frontmatter: null, body: source };
  const lines: string[] = [];
  let offset = open[0].length;
  while (offset < source.length) {
    const newline = source.indexOf("\n", offset);
    const end = newline === -1 ? source.length : newline + 1;
    const line = source.slice(offset, end).replace(/\r?\n$/, "");
    offset = end;
    if (CLOSE_FENCE.test(line)) {
      const body = source.slice(offset);
      if (lines.every((l) => l.trim() === ""))
        return { frontmatter: null, body };
      const properties = readProperties(lines);
      return {
        frontmatter:
          properties === null
            ? { kind: "raw", text: lines.join("\n") }
            : { kind: "properties", properties },
        body,
      };
    }
    lines.push(line);
  }
  return { frontmatter: null, body: source };
}
