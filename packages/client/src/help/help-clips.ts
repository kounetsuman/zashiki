import type { OnboardingClipSource } from "../ui/welcome-tour-slides.js";

// The landing page's hero clip is too large to ship in the app for Help.
const VIDEOS = import.meta.glob(
  ["../../../../site/media/*.mp4", "!**/hero.*"],
  {
    query: "?url",
    import: "default",
    eager: true,
  },
) as Record<string, string>;
const POSTERS = import.meta.glob(
  ["../../../../site/media/*.jpg", "!**/hero.*"],
  {
    query: "?url",
    import: "default",
    eager: true,
  },
) as Record<string, string>;

function byName(urls: Record<string, string>): Map<string, string> {
  return new Map(
    Object.entries(urls).map(([path, url]) => [
      (path.split("/").pop() ?? path).replace(/\.[^.]+$/, ""),
      url,
    ]),
  );
}

const posters = byName(POSTERS);

/**
 * The clips a Help topic can embed with a `:clip:<name>:` line, keyed by the file name in
 * `site/media/` (shared with the landing page and the welcome tour, so each clip exists once).
 */
export const HELP_CLIPS: Readonly<Record<string, OnboardingClipSource>> =
  Object.fromEntries(
    [...byName(VIDEOS)]
      .filter(([name]) => posters.has(name))
      .map(([name, video]) => [
        name,
        { video, poster: posters.get(name) ?? "" },
      ]),
  );
