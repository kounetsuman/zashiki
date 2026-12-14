// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FirstRunSetupWizard } from "./FirstRunSetupWizard.js";

afterEach(cleanup);

const CONFLICT_NOTE =
  "既存のstatusLineは保持されます（ラップして表示を維持します）。";

describe("FirstRunSetupWizard", () => {
  it("connects and defers via Connect and Later", () => {
    const onEnable = vi.fn();
    const onDismiss = vi.fn();
    render(
      <FirstRunSetupWizard
        statusLineConflict={false}
        onEnable={onEnable}
        onDismiss={onDismiss}
      />,
    );
    expect(
      screen.getByRole("heading", { level: 2, name: "Claude Codeとつなぐ" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "つなぐ" }));
    expect(onEnable).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "あとで" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("lists what connecting adds, each tagged with the setting it uses", () => {
    render(
      <FirstRunSetupWizard
        statusLineConflict={false}
        onEnable={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(
      screen.getByText(
        "zashikiの設定を~/.claude/settings.jsonに足します。今ある設定はそのまま残ります。",
      ),
    ).toBeTruthy();
    const rows = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "待ちになった時の通知hooks",
      "セッションの状態をすぐ反映hooks",
      "アカウントの使用率をフッタに表示statusLine",
    ]);
  });

  it("shows the get-pinged clip on top", () => {
    const { container } = render(
      <FirstRunSetupWizard
        statusLineConflict={false}
        onEnable={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(
      container.querySelector(".onboarding-clip-media")?.getAttribute("src"),
    ).toContain("2-get-pinged");
  });

  it("shows the wrap notice only when a statusLine conflicts", () => {
    const { rerender } = render(
      <FirstRunSetupWizard
        statusLineConflict={false}
        onEnable={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(screen.queryByText(CONFLICT_NOTE)).toBeNull();
    rerender(
      <FirstRunSetupWizard
        statusLineConflict={true}
        onEnable={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(screen.getByText(CONFLICT_NOTE)).toBeTruthy();
  });

  it("stays open on Escape and a backdrop click (dismiss is button-only)", () => {
    const onDismiss = vi.fn();
    const { container } = render(
      <FirstRunSetupWizard
        statusLineConflict={false}
        onEnable={() => {}}
        onDismiss={onDismiss}
      />,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    const backdrop = container.querySelector(
      ".onboarding-backdrop",
    ) as HTMLElement;
    fireEvent.click(backdrop);
    expect(onDismiss).not.toHaveBeenCalled();
  });
});
