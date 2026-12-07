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

/**
 * The repo-relative path a wiki link target names, among `relPaths`: `target.md` is tried before
 * `target` itself, and a target with folders matches the end of the path. A file
 * in the linking file's own folder wins, then the shallowest path; the case as written wins over
 * a match that ignores case.
 */
export function resolveWikiLink(
  target: string,
  fromRelPath: string,
  relPaths: readonly string[],
): string | null {
  for (const suffix of [`${target}.md`, target]) {
    const exact = relPaths.filter((path) => endsAtSegment(path, suffix));
    if (exact.length > 0) return pickClosest(exact, fromRelPath);
  }
  for (const suffix of [`${target}.md`, target].map((s) => s.toLowerCase())) {
    const loose = relPaths.filter((path) =>
      endsAtSegment(path.toLowerCase(), suffix),
    );
    if (loose.length > 0) return pickClosest(loose, fromRelPath);
  }
  return null;
}
