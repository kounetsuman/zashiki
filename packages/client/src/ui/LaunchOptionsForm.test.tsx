// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  LaunchOptionsForm,
  type LaunchOptionsFormProps,
} from "./LaunchOptionsForm.js";

afterEach(cleanup);

function renderForm() {
  const onSubmit = vi.fn();
  render(
    <LaunchOptionsForm
      title="New"
      submitLabel="Go"
      onCancel={vi.fn()}
      onSubmit={onSubmit}
    />,
  );
  const field = screen.getByRole("textbox") as HTMLInputElement;
  return { onSubmit, field };
}

describe("LaunchOptionsForm", () => {
  it("shows the field after a dim claude label", () => {
    renderForm();
    expect(document.querySelector(".launch-options-prefix")?.textContent).toBe(
      "claude",
    );
  });

  it("says an unclosed quote is the problem and does not submit", () => {
    const { onSubmit, field } = renderForm();
    fireEvent.change(field, { target: { value: `--name "my run` } });
    expect(screen.getByRole("alert").textContent).toBe(
      "引用符が閉じていません。",
    );
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("refuses an option that cannot run in a Zashiki terminal", () => {
    const { field } = renderForm();
    fireEvent.change(field, { target: { value: "-p hello" } });
    expect(screen.getByRole("alert").textContent).toBe(
      "-pはZashikiのターミナルでは使えません。外してください。",
    );
  });

  it("clears the problem once the input is fixed", () => {
    const { onSubmit, field } = renderForm();
    fireEvent.change(field, { target: { value: "--resume" } });
    fireEvent.change(field, { target: { value: "--chrome" } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith(["--chrome"]);
  });

  it("keeps keys typed in the field from reaching the session list's shortcuts", () => {
    const listKeyDown = vi.fn();
    render(
      // biome-ignore lint/a11y/noStaticElementInteractions: stands in for the session list's key handler
      <div onKeyDown={listKeyDown}>
        <LaunchOptionsForm
          title="New"
          submitLabel="Go"
          onCancel={vi.fn()}
          onSubmit={vi.fn()}
        />
      </div>,
    );
    const field = screen.getByRole("textbox");
    for (const key of ["Enter", "ArrowDown", "ArrowUp", "n", "x"]) {
      fireEvent.keyDown(field, { key, ctrlKey: key.length === 1 });
    }
    expect(listKeyDown).not.toHaveBeenCalled();
  });

  it("closes on Escape wherever the focus is inside the form", () => {
    const onCancel = vi.fn();
    render(
      <LaunchOptionsForm
        title="New"
        submitLabel="Go"
        onCancel={onCancel}
        onSubmit={vi.fn()}
      />,
    );
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    fireEvent.keyDown(screen.getByRole("button", { name: "取消" }), {
      key: "Escape",
    });
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("does not submit on the Enter that confirms an IME composition", () => {
    const { onSubmit, field } = renderForm();
    fireEvent.keyDown(field, { key: "Enter", isComposing: true });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps its field at 16px on touch screens so iOS does not zoom in", () => {
    const css = readFileSync(
      join(import.meta.dirname, "../styles.css"),
      "utf8",
    );
    expect(css).toMatch(
      /@media \(any-pointer: coarse\) \{\s*\.launch-options-input \{\s*font-size: 16px;/,
    );
  });

  describe("presets", () => {
    const presets = [
      { name: "Chrome", args: "--chrome" },
      { name: "Brief", args: `--append-system-prompt "be brief"` },
    ];
    function renderWithPresets(
      overrides: Partial<LaunchOptionsFormProps> = {},
    ) {
      const props = {
        title: "New",
        submitLabel: "Go",
        onCancel: vi.fn(),
        onSubmit: vi.fn(),
        presets,
        onSavePreset: vi.fn(),
        ...overrides,
      };
      render(<LaunchOptionsForm {...props} />);
      const field = screen.getByRole("textbox", {
        name: "claudeのオプション",
      }) as HTMLInputElement;
      return { ...props, field };
    }
    const saveAsPreset = () =>
      screen.getByRole("button", {
        name: "プリセットとして保存",
      }) as HTMLButtonElement;
    const nameField = () =>
      screen.getByRole("textbox", {
        name: "プリセットの名前",
      }) as HTMLInputElement;

    it("lists each preset under the field by name, with its options", () => {
      renderWithPresets();
      const list = screen.getByRole("list", { name: "プリセット" });
      const rows = [...list.querySelectorAll("li")].map((li) => [
        li.querySelector(".launch-options-preset-name")?.textContent,
        li.querySelector(".launch-options-preset-args")?.textContent,
      ]);
      expect(rows).toEqual([
        ["Chrome", "--chrome"],
        ["Brief", `--append-system-prompt "be brief"`],
      ]);
    });

    it("shows no list when there are no presets", () => {
      renderWithPresets({ presets: [] });
      expect(screen.queryByRole("list")).toBeNull();
    });

    it("puts a preset's options in the field on a click, without launching", () => {
      const { field, onSubmit } = renderWithPresets();
      fireEvent.change(field, { target: { value: "--model opus" } });
      fireEvent.click(screen.getByRole("button", { name: /^Brief/ }));
      expect(field.value).toBe(`--append-system-prompt "be brief"`);
      expect(document.activeElement).toBe(field);
      expect(onSubmit).not.toHaveBeenCalled();
    });

    it("keeps a click on a preset from reaching what is behind the form", () => {
      const behind = vi.fn();
      render(
        // biome-ignore lint/a11y/useKeyWithClickEvents: stands in for the menu's backdrop
        // biome-ignore lint/a11y/noStaticElementInteractions: same as above
        <div onClick={behind}>
          <LaunchOptionsForm
            title="New"
            submitLabel="Go"
            onCancel={vi.fn()}
            onSubmit={vi.fn()}
            presets={presets}
          />
        </div>,
      );
      fireEvent.click(screen.getByRole("button", { name: /^Chrome/ }));
      expect(behind).not.toHaveBeenCalled();
    });

    it("saves the field's options as a preset under a typed name, without launching", () => {
      const { field, onSubmit, onSavePreset } = renderWithPresets();
      fireEvent.change(field, { target: { value: " --model haiku " } });
      fireEvent.click(saveAsPreset());
      fireEvent.change(nameField(), { target: { value: " Fast " } });
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
      expect(onSavePreset).toHaveBeenCalledWith({
        name: "Fast",
        args: "--model haiku",
      });
      expect(onSubmit).not.toHaveBeenCalled();
      expect(screen.queryByRole("textbox", { name: "プリセットの名前" })).toBe(
        null,
      );
      expect(field.value).toBe(" --model haiku ");
    });

    it("saves on Enter in the name field instead of launching", () => {
      const { field, onSubmit, onSavePreset } = renderWithPresets();
      fireEvent.change(field, { target: { value: "--chrome" } });
      fireEvent.click(saveAsPreset());
      expect(document.activeElement).toBe(nameField());
      fireEvent.change(nameField(), { target: { value: "Chrome 2" } });
      fireEvent.keyDown(nameField(), { key: "Enter" });
      expect(onSavePreset).toHaveBeenCalledWith({
        name: "Chrome 2",
        args: "--chrome",
      });
      expect(onSubmit).not.toHaveBeenCalled();
    });

    it("offers saving only for options that would launch, and only once named", () => {
      const { field, onSavePreset } = renderWithPresets();
      expect(saveAsPreset().disabled).toBe(true);
      fireEvent.change(field, { target: { value: "-p hi" } });
      expect(saveAsPreset().disabled).toBe(true);
      fireEvent.change(field, { target: { value: "--chrome" } });
      expect(saveAsPreset().disabled).toBe(false);
      fireEvent.click(saveAsPreset());
      const save = screen.getByRole("button", {
        name: "保存",
      }) as HTMLButtonElement;
      expect(save.disabled).toBe(true);
      fireEvent.change(nameField(), { target: { value: "   " } });
      fireEvent.keyDown(nameField(), { key: "Enter" });
      expect(onSavePreset).not.toHaveBeenCalled();
    });

    it("has no Save as preset control without a save handler", () => {
      renderWithPresets({ onSavePreset: undefined });
      expect(
        screen.queryByRole("button", { name: "プリセットとして保存" }),
      ).toBeNull();
    });

    it("leaves naming on Escape, and closes the form on the next Escape", () => {
      const { field, onCancel, onSavePreset } = renderWithPresets();
      fireEvent.change(field, { target: { value: "--chrome" } });
      fireEvent.click(saveAsPreset());
      fireEvent.keyDown(nameField(), { key: "Escape" });
      expect(onCancel).not.toHaveBeenCalled();
      expect(screen.queryByRole("textbox", { name: "プリセットの名前" })).toBe(
        null,
      );
      expect(document.activeElement).toBe(field);
      fireEvent.keyDown(field, { key: "Escape" });
      expect(onCancel).toHaveBeenCalledOnce();
      expect(onSavePreset).not.toHaveBeenCalled();
    });

    it("keeps keys typed in the name field from reaching the session list's shortcuts", () => {
      const listKeyDown = vi.fn();
      render(
        // biome-ignore lint/a11y/noStaticElementInteractions: stands in for the session list's key handler
        <div onKeyDown={listKeyDown}>
          <LaunchOptionsForm
            title="New"
            submitLabel="Go"
            onCancel={vi.fn()}
            onSubmit={vi.fn()}
            presets={presets}
            onSavePreset={vi.fn()}
          />
        </div>,
      );
      fireEvent.change(screen.getByRole("textbox"), {
        target: { value: "--chrome" },
      });
      fireEvent.click(saveAsPreset());
      for (const key of ["Enter", "ArrowDown", "n", "x"]) {
        fireEvent.keyDown(nameField(), { key, ctrlKey: key.length === 1 });
      }
      expect(listKeyDown).not.toHaveBeenCalled();
    });

    it("keeps the preset name field at 16px on touch screens", () => {
      const css = readFileSync(
        join(import.meta.dirname, "../styles.css"),
        "utf8",
      );
      expect(css).toMatch(
        /@media \(any-pointer: coarse\) \{\s*\.launch-options-preset-name-input \{\s*font-size: 16px;/,
      );
    });
  });
});
