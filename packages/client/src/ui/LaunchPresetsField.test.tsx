// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { LaunchPreset } from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LaunchPresetsField } from "./LaunchPresetsField.js";
import { SaveBarWrapper } from "./save-bar-wrapper.testing.js";

afterEach(cleanup);

const saved: LaunchPreset[] = [
  { name: "Chrome", args: "--chrome" },
  { name: "Brief", args: `--append-system-prompt "be brief"` },
];

function renderField(value: LaunchPreset[] = saved) {
  const onSave = vi.fn();
  render(<LaunchPresetsField value={value} onSave={onSave} />, {
    wrapper: SaveBarWrapper,
  });
  return { onSave };
}

const saveButton = () =>
  screen.getByRole("button", { name: "保存" }) as HTMLButtonElement;
const names = () =>
  screen.getAllByRole("textbox", {
    name: "プリセットの名前",
  }) as HTMLInputElement[];
const options = () =>
  screen.getAllByRole("textbox", {
    name: "プリセットのオプション",
  }) as HTMLInputElement[];
const addButton = () =>
  screen.getByRole("button", { name: "プリセットを追加" });

describe("LaunchPresetsField", () => {
  it("lists each saved preset as an editable name and options", () => {
    renderField();
    expect(names().map((n) => n.value)).toEqual(["Chrome", "Brief"]);
    expect(options().map((o) => o.value)).toEqual([
      "--chrome",
      `--append-system-prompt "be brief"`,
    ]);
    expect(saveButton().disabled).toBe(true);
  });

  it("says there are none yet when the list is empty", () => {
    renderField([]);
    expect(screen.getByText("プリセットはまだありません。")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("adds a preset at the end, saved trimmed with the rest", () => {
    const { onSave } = renderField();
    fireEvent.click(addButton());
    fireEvent.change(names()[2] as HTMLInputElement, {
      target: { value: " Fast " },
    });
    fireEvent.change(options()[2] as HTMLInputElement, {
      target: { value: " --model haiku " },
    });
    fireEvent.click(saveButton());
    expect(onSave).toHaveBeenCalledWith([
      ...saved,
      { name: "Fast", args: "--model haiku" },
    ]);
  });

  it("saves an edited name and options", () => {
    const { onSave } = renderField();
    fireEvent.change(names()[0] as HTMLInputElement, {
      target: { value: "Browser" },
    });
    fireEvent.change(options()[0] as HTMLInputElement, {
      target: { value: "--chrome --model opus" },
    });
    fireEvent.click(saveButton());
    expect(onSave).toHaveBeenCalledWith([
      { name: "Browser", args: "--chrome --model opus" },
      saved[1],
    ]);
  });

  it("deletes a preset", () => {
    const { onSave } = renderField();
    fireEvent.click(
      screen.getAllByRole("button", {
        name: "プリセットを削除",
      })[0] as HTMLElement,
    );
    expect(names().map((n) => n.value)).toEqual(["Brief"]);
    fireEvent.click(saveButton());
    expect(onSave).toHaveBeenCalledWith([saved[1]]);
  });

  it("shows the options field's own message for options that cannot launch, and does not save them", () => {
    const { onSave } = renderField();
    fireEvent.change(options()[0] as HTMLInputElement, {
      target: { value: "-p hi" },
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "-pはZashikiのターミナルでは使えません。外してください。",
    );
    fireEvent.click(saveButton());
    expect(onSave).not.toHaveBeenCalled();
    expect(saveButton().disabled).toBe(false);
  });

  it("does not save a preset without a name or without options, and says what is missing", () => {
    const { onSave } = renderField([]);
    fireEvent.click(addButton());
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(options()[0] as HTMLInputElement, {
      target: { value: "--chrome" },
    });
    fireEvent.click(saveButton());
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe(
      "プリセットの名前を入力してください。",
    );

    fireEvent.change(names()[0] as HTMLInputElement, {
      target: { value: "Chrome" },
    });
    fireEvent.change(options()[0] as HTMLInputElement, {
      target: { value: "  " },
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "保存するオプションを入力してください。",
    );
    fireEvent.click(saveButton());
    expect(onSave).not.toHaveBeenCalled();
  });

  it("goes back to the saved presets on Discard", () => {
    renderField();
    fireEvent.click(addButton());
    fireEvent.click(screen.getByRole("button", { name: "破棄" }));
    expect(names().map((n) => n.value)).toEqual(["Chrome", "Brief"]);
  });
});
