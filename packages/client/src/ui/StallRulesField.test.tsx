// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DEFAULT_STALL_RULES } from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StallRulesField } from "./StallRulesField.js";
import { SaveBarWrapper } from "./save-bar-wrapper.testing.js";

afterEach(cleanup);

const TOUCH_FONT_SIZE_RULE =
  /@media \(any-pointer: coarse\) \{\s*\.settings-input,\s*\.settings-select,\s*\.settings-number-input \{\s*font-size: 16px;/;

const saveButton = () => screen.getByRole("button", { name: "保存" });

describe("StallRulesField", () => {
  it("edits the limits and a per-command override, then saves the whole rules", () => {
    const onSave = vi.fn();
    render(<StallRulesField value={DEFAULT_STALL_RULES} onSave={onSave} />, {
      wrapper: SaveBarWrapper,
    });
    expect(saveButton()).toHaveProperty("disabled", true);

    const [launch] = screen.getAllByRole("spinbutton") as HTMLInputElement[];
    fireEvent.change(launch as HTMLInputElement, { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "コマンドを追加" }));
    fireEvent.change(
      screen.getByRole("textbox", { name: "コマンドに含む文字" }),
      {
        target: { value: "make ci" },
      },
    );
    const overrideMinutes = screen.getAllByRole("spinbutton").at(-1);
    fireEvent.change(overrideMinutes as HTMLInputElement, {
      target: { value: "25" },
    });
    fireEvent.click(saveButton());

    expect(onSave).toHaveBeenCalledWith({
      ...DEFAULT_STALL_RULES,
      launchLimitMin: 30,
      overrides: [{ match: "make ci", launchLimitMin: 25 }],
    });
  });

  it("ignores a value below 1 and removes an override", () => {
    const onSave = vi.fn();
    render(
      <StallRulesField
        value={{
          ...DEFAULT_STALL_RULES,
          overrides: [{ match: "make ci", launchLimitMin: 25 }],
        }}
        onSave={onSave}
      />,
      { wrapper: SaveBarWrapper },
    );
    const [launch] = screen.getAllByRole("spinbutton") as HTMLInputElement[];
    fireEvent.change(launch as HTMLInputElement, { target: { value: "0" } });
    expect(launch?.value).toBe("20");
    fireEvent.click(screen.getByRole("button", { name: "削除" }));
    fireEvent.click(saveButton());
    expect(onSave).toHaveBeenCalledWith(DEFAULT_STALL_RULES);
  });

  it("drops a blank override row on save so nothing is left unsaved", () => {
    const onSave = vi.fn();
    render(<StallRulesField value={DEFAULT_STALL_RULES} onSave={onSave} />, {
      wrapper: SaveBarWrapper,
    });
    fireEvent.click(screen.getByRole("button", { name: "コマンドを追加" }));
    fireEvent.click(saveButton());
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(saveButton()).toHaveProperty("disabled", true);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("caps a value above the limit instead of letting the save reset it", () => {
    const onSave = vi.fn();
    render(<StallRulesField value={DEFAULT_STALL_RULES} onSave={onSave} />, {
      wrapper: SaveBarWrapper,
    });
    const [launch, , repeat] = screen.getAllByRole(
      "spinbutton",
    ) as HTMLInputElement[];
    fireEvent.change(launch as HTMLInputElement, { target: { value: "5000" } });
    fireEvent.change(repeat as HTMLInputElement, { target: { value: "5000" } });
    fireEvent.click(saveButton());
    expect(onSave).toHaveBeenCalledWith({
      ...DEFAULT_STALL_RULES,
      launchLimitMin: 1440,
      repeatLimit: 1000,
    });
  });

  it("keeps its inputs at 16px on touch screens so iOS does not zoom in", () => {
    render(
      <StallRulesField
        value={{
          ...DEFAULT_STALL_RULES,
          overrides: [{ match: "make ci", launchLimitMin: 25 }],
        }}
        onSave={vi.fn()}
      />,
      { wrapper: SaveBarWrapper },
    );
    for (const input of screen.getAllByRole("spinbutton")) {
      expect(input.classList.contains("settings-number-input")).toBe(true);
    }
    expect(
      screen.getByRole("textbox").classList.contains("settings-input"),
    ).toBe(true);
    const css = readFileSync(
      join(import.meta.dirname, "SettingsModal.css"),
      "utf8",
    );
    expect(css).toMatch(TOUCH_FONT_SIZE_RULE);
  });
});
