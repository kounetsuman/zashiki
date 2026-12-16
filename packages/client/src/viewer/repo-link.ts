import { isWebLink } from "../lib/web-url.js";

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Whether the browser would resolve `href` against the app's own address, so that following it
 * would replace the app. `http:a.md` is one of these: without `//` it is relative to the page.
 */
export function isLocalLink(href: string): boolean {
  if (isWebLink(href) || href.startsWith("#")) return false;
  return !SCHEME.test(href) || /^https?:/i.test(href);
}

/**
 * The repo-relative path a local link in `fromRelPath` names, or null when it names no file or
 * leaves the repo. A leading `/` means the repo root.
 */
export function resolveRepoLink(
  href: string,
  fromRelPath: string,
): string | null {
  if (SCHEME.test(href)) return null;
  let path: string;
  try {
    path = decodeURIComponent(href.replace(/[?#].*$/s, ""));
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
