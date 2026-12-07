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

function flowList(text: string): string[] | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null;
  const inner = trimmed.slice(1, -1).trim();
  return inner === "" ? [] : inner.split(",").map(unquote);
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
      last.value = [
        ...(Array.isArray(last.value) ? last.value : []),
        unquote(item[1] ?? ""),
      ];
      continue;
    }
    const pair = KEY_LINE.exec(line);
    if (pair === null) return null;
    const raw = pair[2] ?? "";
    properties.push({
      key: (pair[1] ?? "").trim(),
      value: flowList(raw) ?? unquote(raw),
    });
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
