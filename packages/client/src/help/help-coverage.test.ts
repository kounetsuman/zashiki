import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { getHelpTopics } from "./help-content.js";
import {
  entryCovers,
  HELP_TOPIC_SOURCES,
  helpDeclarationProblems,
  helpNotNeededReason,
  isMappableSource,
} from "./help-coverage.js";

const VIEWER_SOURCE = "packages/client/src/viewer/markdown.ts";
const VIEWER_EN = "packages/client/src/help/content/en/41-viewer.md";
const VIEWER_JA = "packages/client/src/help/content/ja/41-viewer.md";

function problems(changedFiles: string[], prBody = ""): string[] {
  return helpDeclarationProblems({ changedFiles, prBody });
}

describe("HELP_TOPIC_SOURCES", () => {
  const clientSources = readdirSync(
    fileURLToPath(new URL("..", import.meta.url)),
    {
      recursive: true,
      encoding: "utf8",
    },
  )
    .map((p) => p.replaceAll("\\", "/"))
    .filter(isMappableSource);

  it("names only topics that exist", () => {
    const ids = new Set(getHelpTopics("en").map((t) => t.id));
    for (const topicId of Object.keys(HELP_TOPIC_SOURCES))
      expect(ids).toContain(topicId);
  });

  it("has every entry cover a source file, so a rename cannot silently disable it", () => {
    for (const [topicId, entries] of Object.entries(HELP_TOPIC_SOURCES)) {
      for (const entry of entries) {
        expect(
          clientSources.some((p) => entryCovers(entry, p)),
          `${topicId}: ${entry}`,
        ).toBe(true);
      }
    }
  });
});

describe("helpDeclarationProblems", () => {
  it("passes a change that touches no mapped source", () => {
    expect(
      problems(["packages/client/src/lib/backoff.ts", "README.md"]),
    ).toEqual([]);
  });

  it("ignores tests and stylesheets next to mapped sources", () => {
    expect(
      problems([
        "packages/client/src/viewer/markdown.test.ts",
        "packages/client/src/ui/Viewer.css",
      ]),
    ).toEqual([]);
  });

  it("fails a mapped source change that leaves its topic alone", () => {
    expect(problems([VIEWER_SOURCE])).toEqual([
      'Source files explained by Help topic "viewer" changed, but the topic did not.',
    ]);
  });

  it("passes when the topic changed in every locale", () => {
    expect(problems([VIEWER_SOURCE, VIEWER_EN, VIEWER_JA])).toEqual([]);
  });

  it("fails a topic changed in one locale only, even without a source change", () => {
    expect(problems([VIEWER_EN])).toEqual([
      'Help topic "viewer" changed without its ja version.',
    ]);
  });

  it("accepts a stated reason in the Help section", () => {
    const body = "## Summary\nx\n\n## Help\n- Not needed: internal refactor\n";
    expect(problems([VIEWER_SOURCE], body)).toEqual([]);
  });

  it("does not let a stated reason excuse a topic changed in one locale only", () => {
    const body = "## Help\n- Not needed: internal refactor\n";
    expect(problems([VIEWER_JA], body)).toEqual([
      'Help topic "viewer" changed without its en version.',
    ]);
  });

  it("reads Help file names the way the app does (underscore, any-case extension)", () => {
    expect(
      problems(["packages/client/src/help/content/en/50_settings.MD"]),
    ).toEqual(['Help topic "settings" changed without its ja version.']);
  });

  it("checks each matching topic separately", () => {
    expect(problems(["packages/client/src/ui/views.ts"])).toHaveLength(2);
  });
});

describe("helpNotNeededReason", () => {
  it("reads the reason from the Help section", () => {
    expect(
      helpNotNeededReason("## Help\nNot needed: only a test helper moved"),
    ).toBe("only a test helper moved");
  });

  it("ignores the line outside the Help section", () => {
    expect(
      helpNotNeededReason("## Summary\nNot needed: x\n## Help\n"),
    ).toBeUndefined();
    expect(
      helpNotNeededReason("## Help\n\n## Changes\nNot needed: x"),
    ).toBeUndefined();
  });

  it("allows subsections inside the Help section", () => {
    expect(
      helpNotNeededReason(
        "## Help\n### Notes\n- Not needed: no visible change",
      ),
    ).toBe("no visible change");
  });

  it("rejects an empty reason, the template placeholder, and a commented-out line", () => {
    expect(helpNotNeededReason("## Help\nNot needed:\n")).toBeUndefined();
    expect(
      helpNotNeededReason("## Help\nNot needed: <reason>\n"),
    ).toBeUndefined();
    expect(
      helpNotNeededReason("## Help\n<!-- Not needed: x -->\n"),
    ).toBeUndefined();
  });

  it("reads bodies with CRLF line endings", () => {
    expect(helpNotNeededReason("## Help\r\n- Not needed: typo fix\r\n")).toBe(
      "typo fix",
    );
  });
});
