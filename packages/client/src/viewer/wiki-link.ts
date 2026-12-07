/** The parts of an Obsidian-style `[[target#heading|label]]` link. */
export interface WikiLink {
  target: string;
  heading: string | null;
  label: string | null;
}

export function parseWikiLink(inner: string): WikiLink | null {
  const bar = inner.indexOf("|");
  const ref = bar === -1 ? inner : inner.slice(0, bar);
  const label = bar === -1 ? null : inner.slice(bar + 1).trim() || null;
  const hash = ref.indexOf("#");
  const target = (hash === -1 ? ref : ref.slice(0, hash)).trim();
  if (target === "") return null;
  const heading = hash === -1 ? null : ref.slice(hash + 1).trim() || null;
  return { target, heading, label };
}

function dirOf(relPath: string): string {
  return relPath.slice(0, relPath.lastIndexOf("/") + 1);
}

function depthOf(relPath: string): number {
  return relPath.split("/").length;
}

function endsAtSegment(relPath: string, suffix: string): boolean {
  return relPath === suffix || relPath.endsWith(`/${suffix}`);
}

function pickClosest(
  candidates: readonly string[],
  fromRelPath: string,
): string | null {
  const ownDir = dirOf(fromRelPath);
  const sameDir = candidates.filter((path) => dirOf(path) === ownDir);
  const pool = sameDir.length > 0 ? sameDir : candidates;
  return (
    [...pool].sort(
      (a, b) => depthOf(a) - depthOf(b) || (a < b ? -1 : a > b ? 1 : 0),
    )[0] ?? null
  );
}

const composed = new WeakMap<readonly string[], Map<string, string>>();

/** Each listed path keyed by its composed form, built once per list. */
function composedPaths(relPaths: readonly string[]): Map<string, string> {
  let byComposed = composed.get(relPaths);
  if (byComposed === undefined) {
    byComposed = new Map(relPaths.map((path) => [path.normalize("NFC"), path]));
    composed.set(relPaths, byComposed);
  }
  return byComposed;
}

/**
 * The repo-relative path a wiki link target names, among `relPaths`: `target.md` is tried before
 * `target` itself, and a target with folders matches the end of the path. A file
 * in the linking file's own folder wins, then the shallowest path; the case as written wins over
 * a match that ignores case. Names compare in composed Unicode, as macOS may store them decomposed.
 */
export function resolveWikiLink(
  target: string,
  fromRelPath: string,
  relPaths: readonly string[],
): string | null {
  const listed = composedPaths(relPaths);
  const paths = [...listed.keys()];
  const from = fromRelPath.normalize("NFC");
  const name = target.normalize("NFC");
  const found = (path: string | null) =>
    path === null ? null : (listed.get(path) ?? null);
  for (const suffix of [`${name}.md`, name]) {
    const exact = paths.filter((path) => endsAtSegment(path, suffix));
    if (exact.length > 0) return found(pickClosest(exact, from));
  }
  for (const suffix of [`${name}.md`, name].map((s) => s.toLowerCase())) {
    const loose = paths.filter((path) =>
      endsAtSegment(path.toLowerCase(), suffix),
    );
    if (loose.length > 0) return found(pickClosest(loose, from));
  }
  return null;
}
