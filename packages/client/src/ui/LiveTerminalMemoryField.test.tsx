// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DEFAULT_LIVE_TERMINAL_MEMORY_PERCENT } from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  formatMemorySize,
  LiveTerminalMemoryField,
} from "./LiveTerminalMemoryField.js";

import { SaveBarWrapper } from "./save-bar-wrapper.testing.js";

afterEach(cleanup);

const GIB = 1024 * 1024 * 1024;
const saveButton = () => screen.getByRole("button", { name: "保存" });
const input = () => screen.getByRole("spinbutton") as HTMLInputElement;

describe("formatMemorySize", () => {
  it("shows GB to one decimal place from 1 GB up, and whole MB below", () => {
    expect(formatMemorySize(32 * GIB)).toBe("32 GB");
    expect(formatMemorySize(1.6 * GIB)).toBe("1.6 GB");
    expect(formatMemorySize(0.08 * 8 * GIB)).toBe("655 MB");
  });
});

describe("LiveTerminalMemoryField", () => {
  it("shows the saved percent and the memory it amounts to on this machine", () => {
    render(
      <LiveTerminalMemoryField
        value={DEFAULT_LIVE_TERMINAL_MEMORY_PERCENT}
        machineMemoryBytes={32 * GIB}
        onSave={vi.fn()}
      />,
      { wrapper: SaveBarWrapper },
    );
    expect(input().value).toBe("5");
    expect(screen.getByText(/1\.6 GB/).textContent).toContain("32 GB");
  });

  it("leaves out the amount when the machine's memory is unknown", () => {
    render(
      <LiveTerminalMemoryField
        value={5}
        machineMemoryBytes={null}
        onSave={vi.fn()}
      />,
      { wrapper: SaveBarWrapper },
    );
    expect(screen.queryByText(/GB/)).toBeNull();
  });

  it("follows the draft in the amount, and saves the percent on Save", () => {
    const onSave = vi.fn();
    render(
      <LiveTerminalMemoryField
        value={5}
        machineMemoryBytes={32 * GIB}
        onSave={onSave}
      />,
      { wrapper: SaveBarWrapper },
    );
    expect(saveButton().hasAttribute("disabled")).toBe(true);
    fireEvent.change(input(), { target: { value: "10" } });
    expect(screen.getByText(/3\.2 GB/)).toBeTruthy();
    fireEvent.click(saveButton());
    expect(onSave).toHaveBeenCalledWith(10);
  });

  it("holds the percent to a whole number from 1 to 50", () => {
    render(
      <LiveTerminalMemoryField
        value={5}
        machineMemoryBytes={null}
        onSave={vi.fn()}
      />,
      { wrapper: SaveBarWrapper },
    );
    fireEvent.change(input(), { target: { value: "80" } });
    expect(input().value).toBe("50");
    fireEvent.change(input(), { target: { value: "0" } });
    expect(input().value).toBe("50");
  });

  it("follows the saved percent when it changes elsewhere", () => {
    const { rerender } = render(
      <LiveTerminalMemoryField
        value={5}
        machineMemoryBytes={null}
        onSave={vi.fn()}
      />,
      { wrapper: SaveBarWrapper },
    );
    rerender(
      <LiveTerminalMemoryField
        value={20}
        machineMemoryBytes={null}
        onSave={vi.fn()}
      />,
    );
    expect(input().value).toBe("20");
    expect(saveButton().hasAttribute("disabled")).toBe(true);
  });

  it("keeps its input at 16px on touch screens so iOS does not zoom in", () => {
    const css = readFileSync(
      join(import.meta.dirname, "SettingsModal.css"),
      "utf8",
    );
    expect(css).toMatch(
      /@media \(any-pointer: coarse\) \{\s*\.settings-input,\s*\.settings-select,\s*\.settings-number-input \{\s*font-size: 16px;/,
    );
  });
});
