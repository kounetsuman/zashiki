// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isImeInputLogEnabled } from "../lib/ime-input-log.js";
import { LogFileRows, LogFilesField } from "./LogFilesField.js";
import { SaveBarWrapper } from "./save-bar-wrapper.testing.js";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const input = () => screen.getByRole("spinbutton") as HTMLInputElement;
const saveButton = () => screen.getByRole("button", { name: "保存" });

describe("LogFilesField", () => {
  it("saves a whole number of MB from 1 to 100", () => {
    const onSave = vi.fn();
    render(<LogFilesField maxMb={10} onSave={onSave} />, {
      wrapper: SaveBarWrapper,
    });
    expect(saveButton().hasAttribute("disabled")).toBe(true);
    fireEvent.change(input(), { target: { value: "0" } });
    expect(input().value).toBe("10");
    fireEvent.change(input(), { target: { value: "500" } });
    fireEvent.click(saveButton());
    expect(onSave).toHaveBeenCalledWith(100);
  });

  it("follows the size when it changes elsewhere", () => {
    const { rerender } = render(<LogFilesField maxMb={10} onSave={vi.fn()} />, {
      wrapper: SaveBarWrapper,
    });
    rerender(<LogFilesField maxMb={30} onSave={vi.fn()} />);
    expect(input().value).toBe("30");
  });

  it("names the size and says what a larger one does", () => {
    render(<LogFilesField maxMb={10} onSave={vi.fn()} />, {
      wrapper: SaveBarWrapper,
    });
    expect(screen.getByLabelText("1ファイルの最大サイズ")).toBe(input());
    expect(
      screen.getByText("大きくすると、より古い記録まで残ります。").id,
    ).toBe(input().getAttribute("aria-describedby"));
  });

  it("keeps its input at 16px on touch screens so iOS does not zoom in", () => {
    render(<LogFilesField maxMb={10} onSave={vi.fn()} />, {
      wrapper: SaveBarWrapper,
    });
    expect(input().classList.contains("settings-number-input")).toBe(true);
    const css = readFileSync(
      join(import.meta.dirname, "SettingsModal.css"),
      "utf8",
    );
    expect(css).toMatch(
      /@media \(any-pointer: coarse\) \{\s*\.settings-input,\s*\.settings-select,\s*\.settings-number-input \{\s*font-size: 16px;/,
    );
  });
});

describe("LogFileRows", () => {
  it("says what each log file holds", () => {
    render(<LogFileRows />);
    expect(screen.getByText("server.log")).toBeTruthy();
    expect(screen.getByText("エラーと、起動・終了の記録。")).toBeTruthy();
    expect(
      screen.getByText("ターミナルを開くなどの操作にかかった時間。"),
    ).toBeTruthy();
  });

  it("records input only while the input.log switch is on, and warns of passwords", () => {
    render(<LogFileRows />);
    const box = screen.getByRole("switch", {
      name: "input.log",
    }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getByText(/パスワード/).id).toBe(
      box.getAttribute("aria-describedby"),
    );
    fireEvent.click(box);
    expect(isImeInputLogEnabled(window.localStorage)).toBe(true);
    fireEvent.click(box);
    expect(isImeInputLogEnabled(window.localStorage)).toBe(false);
  });

  it("shows whether server.log and operations.log are written, and applies a change at once", () => {
    const onSetServerLogEnabled = vi.fn();
    const onSetOperationsLogEnabled = vi.fn();
    render(
      <LogFileRows
        serverLogEnabled={true}
        operationsLogEnabled={false}
        onSetServerLogEnabled={onSetServerLogEnabled}
        onSetOperationsLogEnabled={onSetOperationsLogEnabled}
      />,
    );
    const server = screen.getByRole("switch", {
      name: "server.log",
    }) as HTMLInputElement;
    const operations = screen.getByRole("switch", {
      name: "operations.log",
    }) as HTMLInputElement;
    expect(server.checked).toBe(true);
    expect(operations.checked).toBe(false);
    expect(screen.getByText("エラーと、起動・終了の記録。").id).toBe(
      server.getAttribute("aria-describedby"),
    );

    fireEvent.click(server);
    expect(onSetServerLogEnabled).toHaveBeenCalledWith(false);
    fireEvent.click(operations);
    expect(onSetOperationsLogEnabled).toHaveBeenCalledWith(true);
  });

  it("has no server.log or operations.log switch without a handler", () => {
    render(<LogFileRows serverLogEnabled={true} operationsLogEnabled={true} />);
    expect(screen.queryByRole("switch", { name: "server.log" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "operations.log" })).toBeNull();
  });

  it("is on already for someone who had switched it on from the console", () => {
    window.localStorage.setItem("zk.imeInputLog", "on");
    render(<LogFileRows />);
    expect((screen.getByRole("switch") as HTMLInputElement).checked).toBe(true);
  });
});
