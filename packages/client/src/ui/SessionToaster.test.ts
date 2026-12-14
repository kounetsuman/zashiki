import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const NOTIFY_LABEL_KEYS = [
  "waiting",
  "done",
  "subagentStart",
  "subagentEnd",
  "shellStart",
  "shellEnd",
] as const;

describe("session toast status labels", () => {
  it.each(["ja", "en"])("carry no emoji in %s", (locale) => {
    const messages = JSON.parse(
      readFileSync(
        join(import.meta.dirname, "..", "i18n", "locales", `${locale}.json`),
        "utf8",
      ),
    ) as { notification: Record<string, string> };
    for (const key of NOTIFY_LABEL_KEYS) {
      expect(messages.notification[key]).not.toMatch(
        /\p{Extended_Pictographic}/u,
      );
    }
  });
});

describe("session toaster stack", () => {
  it("scrolls within the window so every toast stays reachable on a short screen", () => {
    const css = readFileSync(
      join(import.meta.dirname, "..", "styles.css"),
      "utf8",
    );
    const rule = /\.session-toaster \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/top: 12px;/);
    expect(rule).toMatch(/max-height: calc\(100vh - 24px\);/);
    expect(rule).toMatch(/overflow-y: auto;/);
  });
});
