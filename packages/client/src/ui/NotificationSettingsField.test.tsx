// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DEFAULT_NOTIFICATION_SETTINGS, SOUND_PRESETS } from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NotificationSettingsField } from "./NotificationSettingsField.js";

afterEach(cleanup);

const noop = () => {};

describe("NotificationSettingsField sound presets", () => {
  it("plays a preset once when it is chosen for an event, and saves it", () => {
    const previewSound = vi.fn();
    const onChange = vi.fn();
    render(
      <NotificationSettingsField
        value={DEFAULT_NOTIFICATION_SETTINGS}
        onChange={onChange}
        previewSound={previewSound}
      />,
    );
    fireEvent.change(screen.getByLabelText("完了 — 音の種類"), {
      target: { value: "bell" },
    });
    expect(previewSound).toHaveBeenCalledOnce();
    expect(previewSound).toHaveBeenCalledWith("bell");
    expect(onChange.mock.calls[0]?.[0].categories.done.soundType).toBe("bell");
  });

  it("has no separate preview row", () => {
    render(
      <NotificationSettingsField
        value={DEFAULT_NOTIFICATION_SETTINGS}
        onChange={noop}
        previewSound={noop}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("disables the per-category sound-preset select while the master is off", () => {
    render(
      <NotificationSettingsField
        value={{ ...DEFAULT_NOTIFICATION_SETTINGS, enabled: false }}
        onChange={noop}
        previewSound={noop}
      />,
    );
    expect(
      (screen.getByLabelText("完了 — 音の種類") as HTMLSelectElement).disabled,
    ).toBe(true);
  });

  it("disables a category's sound-preset select when that category's sound is off", () => {
    const value = {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      categories: {
        ...DEFAULT_NOTIFICATION_SETTINGS.categories,
        done: {
          ...DEFAULT_NOTIFICATION_SETTINGS.categories.done,
          sound: false,
        },
      },
    };
    render(
      <NotificationSettingsField
        value={value}
        onChange={noop}
        previewSound={noop}
      />,
    );
    expect(
      (screen.getByLabelText("完了 — 音の種類") as HTMLSelectElement).disabled,
    ).toBe(true);
  });

  it("offers every preset as an option for a category", () => {
    render(
      <NotificationSettingsField
        value={DEFAULT_NOTIFICATION_SETTINGS}
        onChange={noop}
        previewSound={noop}
      />,
    );
    const select = screen.getByLabelText(
      "完了 — 音の種類",
    ) as HTMLSelectElement;
    expect(select.querySelectorAll("option")).toHaveLength(
      SOUND_PRESETS.length,
    );
  });
});

describe("NotificationSettingsField max visible toasts", () => {
  const label = "同時に表示する件数";

  it("offers 3 to 10 and shows the current value", () => {
    render(
      <NotificationSettingsField
        value={{ ...DEFAULT_NOTIFICATION_SETTINGS, maxVisibleToasts: 6 }}
        onChange={noop}
        previewSound={noop}
      />,
    );
    const select = screen.getByLabelText(label) as HTMLSelectElement;
    expect(select.value).toBe("6");
    expect([...select.options].map((o) => o.value)).toEqual([
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
      "10",
    ]);
  });

  it("saves the chosen number with the rest of the settings", () => {
    const onChange = vi.fn();
    render(
      <NotificationSettingsField
        value={DEFAULT_NOTIFICATION_SETTINGS}
        onChange={onChange}
        previewSound={noop}
      />,
    );
    fireEvent.change(screen.getByLabelText(label), { target: { value: "8" } });
    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_NOTIFICATION_SETTINGS,
      maxVisibleToasts: 8,
    });
  });

  it("is disabled while the master is off", () => {
    render(
      <NotificationSettingsField
        value={{ ...DEFAULT_NOTIFICATION_SETTINGS, enabled: false }}
        onChange={noop}
        previewSound={noop}
      />,
    );
    expect((screen.getByLabelText(label) as HTMLSelectElement).disabled).toBe(
      true,
    );
  });

  it("keeps its select at 16px on touch screens so iOS does not zoom in", () => {
    render(
      <NotificationSettingsField
        value={DEFAULT_NOTIFICATION_SETTINGS}
        onChange={noop}
        previewSound={noop}
      />,
    );
    expect(
      screen.getByLabelText(label).classList.contains("settings-select"),
    ).toBe(true);
    const css = readFileSync(
      join(import.meta.dirname, "SettingsModal.css"),
      "utf8",
    );
    expect(css).toMatch(
      /@media \(any-pointer: coarse\) \{\s*\.settings-input,\s*\.settings-select,\s*\.settings-number-input \{\s*font-size: 16px;/,
    );
  });
});
