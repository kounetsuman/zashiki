// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isImeInputLogEnabled } from "../lib/ime-input-log.js";
import { LogFilesField, RecordInputField } from "./LogFilesField.js";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const input = () => screen.getByRole("spinbutton") as HTMLInputElement;
const saveButton = () => screen.getByRole("button", { name: "保存" });
const helpMark = () =>
  screen.getByRole("button", { name: "ログファイルの最大サイズについて" });

describe("LogFilesField", () => {
  it("saves a whole number of MB from 1 to 100", () => {
    const onSave = vi.fn();
    render(<LogFilesField maxMb={10} onSave={onSave} />);
    expect(saveButton().hasAttribute("disabled")).toBe(true);
    fireEvent.change(input(), { target: { value: "0" } });
    expect(input().value).toBe("10");
    fireEvent.change(input(), { target: { value: "500" } });
    fireEvent.click(saveButton());
    expect(onSave).toHaveBeenCalledWith(100);
  });

  it("follows the size when it changes elsewhere", () => {
    const { rerender } = render(<LogFilesField maxMb={10} onSave={vi.fn()} />);
    rerender(<LogFilesField maxMb={30} onSave={vi.fn()} />);
    expect(input().value).toBe("30");
  });

  it("explains the size on hover and on keyboard focus", () => {
    render(<LogFilesField maxMb={10} onSave={vi.fn()} />);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.mouseEnter(helpMark());
    expect(screen.getByRole("tooltip").textContent).toContain(
      "不具合の原因を調べるときに役立ちます",
    );
    fireEvent.mouseLeave(helpMark());
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.focus(helpMark());
    expect(screen.getByRole("tooltip").id).toBe(
      helpMark().getAttribute("aria-describedby"),
    );
    fireEvent.blur(helpMark());
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("says what each log file holds", () => {
    render(<LogFilesField maxMb={10} onSave={vi.fn()} />);
    const list = document.querySelector("dl")?.textContent;
    expect(list).toContain("server.logエラー、起動・終了の記録");
    expect(list).toContain("operations.log端末を開く");
    expect(list).toContain("input.log端末に入力した文字");
  });

  it("keeps its input at 16px on touch screens so iOS does not zoom in", () => {
    const css = readFileSync(
      join(import.meta.dirname, "SettingsModal.css"),
      "utf8",
    );
    expect(css).toMatch(
      /@media \(any-pointer: coarse\) \{\s*\.log-files-input \{\s*font-size: 16px;/,
    );
  });
});

describe("RecordInputField", () => {
  it("is off until switched on, and warns of passwords", () => {
    render(<RecordInputField />);
    const box = screen.getByRole("checkbox") as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getByText(/パスワード/).id).toBe(
      box.getAttribute("aria-describedby"),
    );
    fireEvent.click(box);
    expect(isImeInputLogEnabled(window.localStorage)).toBe(true);
    fireEvent.click(box);
    expect(isImeInputLogEnabled(window.localStorage)).toBe(false);
  });

  it("is on already for someone who had switched it on from the console", () => {
    window.localStorage.setItem("zk.imeInputLog", "on");
    render(<RecordInputField />);
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
      true,
    );
  });
});
