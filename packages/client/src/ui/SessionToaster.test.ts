import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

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
