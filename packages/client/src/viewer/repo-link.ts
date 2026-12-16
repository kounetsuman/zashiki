import { isWebLink } from "../lib/web-url.js";

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** A file name with an extension and a `:line` or `:line:column` after it, as in `src/a.ts:42`. */
const LINE_SUFFIX = /^([^:?#]*\.[^:?#]*):\d+(:\d+)?(?=$|[?#])/;

function withoutLine(href: string): string {
  return href.replace(LINE_SUFFIX, "$1");
}

/**
 * Whether the browser would resolve `href` against the app's own address, so that following it
 * would replace the app. `http:a.md` is one of these: without `//` it is relative to the page.
 */
export function isLocalLink(href: string): boolean {
  if (isWebLink(href) || href.startsWith("#")) return false;
  return !SCHEME.test(withoutLine(href)) || /^https?:/i.test(href);
}

/**
 * The repo-relative path a local link in `fromRelPath` names, or null when it names no file or
 * leaves the repo. A leading `/` means the repo root.
 */
export function resolveRepoLink(
  href: string,
  fromRelPath: string,
): string | null {
  const file = withoutLine(href);
  if (SCHEME.test(file)) return null;
  let path: string;
  try {
    path = decodeURIComponent(file.replace(/[?#].*$/s, ""));
  } catch {
    return null;
  }
  if (/(^|\/)\.{0,2}$/.test(path)) return null;
  const segments = path.startsWith("/") ? [] : fromRelPath.split("/");
  segments.pop();
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") segments.push(segment);
    else if (segments.pop() === undefined) return null;
  }
  return segments.join("/") || null;
}
