// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LaunchOptionsForm } from "./LaunchOptionsForm.js";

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
});
