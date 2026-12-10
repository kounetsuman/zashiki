// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { OrgAppearanceEditor } from "./OrgAppearanceEditor.js";

afterEach(cleanup);

const LONG_ORG = "a-very-long-organization-name-for-layout";

describe("OrgAppearanceEditor", () => {
  it("shows the full org name on hover so a truncated name stays readable", () => {
    render(
      <OrgAppearanceEditor
        orgs={[LONG_ORG]}
        colors={{}}
        aliases={{}}
        onSaveColor={() => {}}
        onSaveAlias={() => {}}
      />,
    );
    expect(screen.getByText(LONG_ORG).getAttribute("title")).toBe(LONG_ORG);
  });

  it("keeps the name column a fixed width and truncates long names so every row's controls line up", () => {
    const css = readFileSync(
      join(import.meta.dirname, "SettingsModal.css"),
      "utf8",
    );
    const rule = /\.settings-org-appearance-name \{([^}]*)\}/.exec(css)?.[1];
    expect(rule).toBeDefined();
    expect(rule).toMatch(/flex: 0 1 \d+px;/);
    expect(rule).toMatch(/min-width: \d+px;/);
    expect(rule).toMatch(/overflow: hidden;/);
    expect(rule).toMatch(/text-overflow: ellipsis;/);
    expect(rule).toMatch(/white-space: nowrap;/);
  });
});
