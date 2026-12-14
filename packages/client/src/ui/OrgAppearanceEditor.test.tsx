// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OrgAppearanceEditor } from "./OrgAppearanceEditor.js";
import { SaveBarWrapper } from "./save-bar-wrapper.testing.js";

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
    const grid = /\.settings-org-appearance \{([^}]*)\}/.exec(css)?.[1];
    expect(grid).toMatch(/grid-template-columns: \d+px /);
    const rule = /\.settings-org-appearance-name \{([^}]*)\}/.exec(css)?.[1];
    expect(rule).toBeDefined();
    expect(rule).toMatch(/overflow: hidden;/);
    expect(rule).toMatch(/text-overflow: ellipsis;/);
    expect(rule).toMatch(/white-space: nowrap;/);
  });

  it("offers a reset only for an org with its own color", () => {
    render(
      <OrgAppearanceEditor
        orgs={["acme", "beta"]}
        colors={{ acme: "#7aa2f7" }}
        aliases={{}}
        onSaveColor={() => {}}
        onSaveAlias={() => {}}
      />,
    );
    expect(screen.getAllByRole("button", { name: "自動に戻す" })).toHaveLength(
      1,
    );
    expect(screen.getByText("自動")).toBeTruthy();
  });

  it("saves an alias draft from the save bar", () => {
    const onSaveAlias = vi.fn();
    render(
      <OrgAppearanceEditor
        orgs={["acme"]}
        colors={{}}
        aliases={{ acme: "Frontend" }}
        onSaveColor={() => {}}
        onSaveAlias={onSaveAlias}
      />,
      { wrapper: SaveBarWrapper },
    );
    const save = screen.getByRole("button", {
      name: "保存",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("acme の表示名"), {
      target: { value: " FE " },
    });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(onSaveAlias).toHaveBeenCalledWith("acme", "FE");
  });
});
