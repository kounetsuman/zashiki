// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  DEFAULT_DASHBOARD_SETTINGS,
  DEFAULT_FILE_SIZE_LIMITS,
  DEFAULT_FOOTER_THRESHOLDS,
  DEFAULT_NOTIFICATION_SETTINGS,
  DEFAULT_STALL_RULES,
  type UpdateCheckResultMessage,
} from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SettingsModal } from "./SettingsModal.js";

afterEach(cleanup);

const noop = () => {};

describe("SettingsModal shell", () => {
  it("renders a dialog with General and Developer tabs, General active by default", () => {
    render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    expect(screen.getByRole("dialog", { name: "設定" })).toBeTruthy();
    const general = screen.getByRole("tab", { name: "一般" });
    const developer = screen.getByRole("tab", { name: "開発者向け" });
    expect(general.getAttribute("aria-selected")).toBe("true");
    expect(developer.getAttribute("aria-selected")).toBe("false");
  });

  it("closes on Escape", () => {
    const onClose = vi.fn();
    render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={onClose} />,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes on Escape pressed from a control inside the dialog", () => {
    const onClose = vi.fn();
    render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={onClose} />,
    );
    fireEvent.keyDown(screen.getByLabelText("表示言語"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes on the close button", () => {
    const onClose = vi.fn();
    render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={onClose} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes on a backdrop click but not on a click inside the dialog", () => {
    const onClose = vi.fn();
    const { container } = render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={onClose} />,
    );
    fireEvent.click(screen.getByRole("dialog", { name: "設定" }));
    expect(onClose).not.toHaveBeenCalled();
    const backdrop = container.querySelector(".modal-backdrop") as HTMLElement;
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps an unsaved language draft when switching to Developer and back", () => {
    render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    fireEvent.change(screen.getByLabelText("表示言語"), {
      target: { value: "en" },
    });
    fireEvent.click(screen.getByRole("tab", { name: "開発者向け" }));
    fireEvent.click(screen.getByRole("tab", { name: "一般" }));
    const select = screen.getByLabelText("表示言語") as HTMLSelectElement;
    expect(select.value).toBe("en");
    expect(
      (screen.getByRole("button", { name: "保存" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });
});

describe("SettingsModal layout", () => {
  it("names the tabs General / Organizations / Notifications / Developer and titles each panel with its tab", () => {
    render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "一般",
      "組織",
      "通知",
      "開発者向け",
    ]);
    expect(
      screen.getByRole("heading", { name: "一般", level: 3 }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "通知" }));
    expect(
      screen.getByRole("heading", { name: "通知", level: 3 }),
    ).toBeTruthy();
  });

  it("points every label at a control that exists", () => {
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        fontSize={13}
        editor=""
        onSaveEditor={noop}
        footerThresholds={DEFAULT_FOOTER_THRESHOLDS}
        onSaveFooterThresholds={noop}
        stallRules={DEFAULT_STALL_RULES}
        onSaveStallRules={noop}
      />,
    );
    const labels = [...document.querySelectorAll("label[for]")];
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      const target = label.getAttribute("for") ?? "";
      expect(
        document.getElementById(target),
        label.textContent ?? "",
      ).not.toBeNull();
    }
    expect(
      screen.getByRole("group", { name: "ターミナルの文字サイズ" }),
    ).toBeTruthy();
  });

  it("offers one save button, in the save bar, for every draft field", () => {
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        editor=""
        onSaveEditor={noop}
        fileSizeLimits={DEFAULT_FILE_SIZE_LIMITS}
        onSaveFileSizeLimits={noop}
        footerThresholds={DEFAULT_FOOTER_THRESHOLDS}
        onSaveFooterThresholds={noop}
        stallRules={DEFAULT_STALL_RULES}
        onSaveStallRules={noop}
        dashboard={DEFAULT_DASHBOARD_SETTINGS}
        onSaveDashboard={noop}
        liveTerminalMemoryPercent={5}
        onSaveLiveTerminalMemoryPercent={noop}
      />,
    );
    expect(screen.getAllByRole("button", { name: "保存" })).toHaveLength(1);
    expect(screen.getByRole("status").textContent).not.toContain(
      "保存していない変更",
    );
  });
});

describe("SettingsModal tab switch motion", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps the fading-out panel inert and unclickable until it is hidden", () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "matchMedia",
      (query: string) => ({ matches: false, media: query }) as MediaQueryList,
    );
    render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    const general = document.getElementById(
      "settings-panel-general",
    ) as HTMLElement;
    fireEvent.click(screen.getByRole("tab", { name: "組織" }));
    expect(general.hidden).toBe(false);
    expect(general.classList.contains("is-leaving")).toBe(true);
    expect(general.hasAttribute("inert")).toBe(true);

    act(() => vi.advanceTimersByTime(200));
    expect(general.hidden).toBe(true);
    expect(general.hasAttribute("inert")).toBe(false);

    const css = readFileSync(
      join(import.meta.dirname, "SettingsModal.css"),
      "utf8",
    );
    expect(/\.settings-panel\.is-leaving \{([^}]*)\}/.exec(css)?.[1]).toMatch(
      /pointer-events: none;/,
    );
  });
});

describe("SettingsModal General tab", () => {
  it("reflects the current language in the dropdown and disables Save when unchanged", () => {
    render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    const select = screen.getByLabelText("表示言語") as HTMLSelectElement;
    expect(select.value).toBe("ja");
    const save = screen.getByRole("button", {
      name: "保存",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
  });

  it("renders the ja / en options", () => {
    render(
      <SettingsModal language="en" onSaveLanguage={noop} onClose={noop} />,
    );
    expect(screen.getByRole("option", { name: "日本語" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "English" })).toBeTruthy();
  });

  it("calls onSaveLanguage with the selected language after changing it and saving", () => {
    const onSaveLanguage = vi.fn();
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={onSaveLanguage}
        onClose={noop}
      />,
    );
    fireEvent.change(screen.getByLabelText("表示言語"), {
      target: { value: "en" },
    });
    const save = screen.getByRole("button", {
      name: "保存",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(onSaveLanguage).toHaveBeenCalledWith("en");
  });

  it("surfaces the unsaved-changes bar on a draft edit and saves it via Save all", () => {
    const onSaveLanguage = vi.fn();
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={onSaveLanguage}
        onClose={noop}
      />,
    );
    expect(screen.queryByText("保存していない変更があります")).toBeNull();

    fireEvent.change(screen.getByLabelText("表示言語"), {
      target: { value: "en" },
    });
    expect(screen.getByText("保存していない変更があります")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(onSaveLanguage).toHaveBeenCalledWith("en");
  });

  it("reverts a draft edit and hides the bar via Discard", () => {
    render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    const select = screen.getByLabelText("表示言語") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "en" } });
    expect(screen.getByText("保存していない変更があります")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "破棄" }));
    expect(select.value).toBe("ja");
    expect(screen.queryByText("保存していない変更があります")).toBeNull();
  });

  it("keeps no per-field save button for the language", () => {
    render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    expect(screen.getAllByRole("button", { name: "保存" })).toHaveLength(1);
  });

  it("does not render the font-size controls when fontSize is omitted", () => {
    render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    expect(screen.queryByText("ターミナルの文字サイズ")).toBeNull();
  });

  it("shows the current font size and wires A- / A+ / reset", () => {
    const onIncreaseFontSize = vi.fn();
    const onDecreaseFontSize = vi.fn();
    const onResetFontSize = vi.fn();
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        fontSize={13}
        onIncreaseFontSize={onIncreaseFontSize}
        onDecreaseFontSize={onDecreaseFontSize}
        onResetFontSize={onResetFontSize}
      />,
    );
    expect(screen.getByText("13px")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "文字を大きく" }));
    fireEvent.click(screen.getByRole("button", { name: "文字を小さく" }));
    fireEvent.click(screen.getByRole("button", { name: "既定に戻す" }));
    expect(onIncreaseFontSize).toHaveBeenCalledTimes(1);
    expect(onDecreaseFontSize).toHaveBeenCalledTimes(1);
    expect(onResetFontSize).toHaveBeenCalledTimes(1);
  });

  it("disables A+ at the maximum and A- at the minimum", () => {
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        fontSize={32}
        canIncreaseFontSize={false}
        canDecreaseFontSize={true}
      />,
    );
    expect(
      (
        screen.getByRole("button", {
          name: "文字を大きく",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByRole("button", {
          name: "文字を小さく",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("disables Reset when canResetFontSize is false", () => {
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        fontSize={13}
        canResetFontSize={false}
      />,
    );
    expect(
      (screen.getByRole("button", { name: "既定に戻す" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("labels the font-size controls as a group", () => {
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        fontSize={13}
      />,
    );
    expect(
      screen.getByRole("group", { name: "ターミナルの文字サイズ" }),
    ).toBeTruthy();
  });

  it("hides the clipboard-edit toggle when onSetClipboardEditModal is omitted", () => {
    render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    expect(screen.queryByText("複数行のコピーで編集画面を出す")).toBeNull();
  });

  it("reflects and toggles the clipboard-edit setting", () => {
    const onSetClipboardEditModal = vi.fn();
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        clipboardEditModal={true}
        onSetClipboardEditModal={onSetClipboardEditModal}
      />,
    );
    const box = screen.getByRole("switch", {
      name: "複数行のコピーで編集画面を出す",
    }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(onSetClipboardEditModal).toHaveBeenCalledWith(false);
  });

  it("hides the editor field when onSaveEditor is omitted", () => {
    render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    expect(screen.queryByText("起動コマンド")).toBeNull();
  });

  it("reflects the current editor command and saves an edit from the save bar", () => {
    const onSaveEditor = vi.fn();
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        editor="cursor -g"
        onSaveEditor={onSaveEditor}
      />,
    );
    const input = screen.getByRole("textbox", {
      name: "起動コマンド",
    }) as HTMLInputElement;
    expect(input.value).toBe("cursor -g");
    const save = screen.getByRole("button", {
      name: "保存",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(input, { target: { value: "code -w" } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(onSaveEditor).toHaveBeenCalledWith("code -w");
  });

  it("shows the welcome-guide entry only when onShowOnboarding is provided and calls it on click", () => {
    const onShowOnboarding = vi.fn();
    const { rerender } = render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    expect(screen.queryByRole("button", { name: "もう一度見る" })).toBeNull();
    rerender(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        onShowOnboarding={onShowOnboarding}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "もう一度見る" }));
    expect(onShowOnboarding).toHaveBeenCalledOnce();
  });

  it("hides the update-check entry when onCheckForUpdates is omitted", () => {
    render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    expect(screen.queryByRole("button", { name: "確認する" })).toBeNull();
  });

  it("runs the check and shows the newer version when one is available", async () => {
    const onCheckForUpdates = vi.fn().mockResolvedValue({
      t: "update.check.result",
      status: "available",
      version: "0.2.0",
    } satisfies UpdateCheckResultMessage);
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        onCheckForUpdates={onCheckForUpdates}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "確認する" }));
    expect(onCheckForUpdates).toHaveBeenCalledOnce();
    expect(
      await screen.findByText("バージョン 0.2.0 が利用できます。"),
    ).toBeTruthy();
  });

  it("reports being up to date", async () => {
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        onCheckForUpdates={vi.fn().mockResolvedValue({
          t: "update.check.result",
          status: "upToDate",
          version: null,
        } satisfies UpdateCheckResultMessage)}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "確認する" }));
    expect(await screen.findByText("最新バージョンです。")).toBeTruthy();
  });

  it("reports an error when the check rejects", async () => {
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        onCheckForUpdates={vi.fn().mockRejectedValue(new Error("offline"))}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "確認する" }));
    expect(
      await screen.findByText("アップデートを確認できませんでした。"),
    ).toBeTruthy();
  });

  it("shows the memory field for background terminals only with its handler, and saves the percent", () => {
    const onSave = vi.fn();
    const { rerender } = render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    const label = "裏で残しておくターミナルの割合";
    expect(screen.queryByLabelText(label)).toBeNull();
    rerender(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        liveTerminalMemoryPercent={5}
        machineMemoryBytes={16 * 1024 * 1024 * 1024}
        onSaveLiveTerminalMemoryPercent={onSave}
      />,
    );
    const field = screen.getByLabelText(label) as HTMLInputElement;
    expect(field.value).toBe("5");
    expect(screen.getByText("約819 MB / 16 GB")).toBeTruthy();
    fireEvent.change(field, { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(onSave).toHaveBeenCalledWith(25);
  });
});

describe("SettingsModal Organizations tab", () => {
  const openOrganizations = () =>
    fireEvent.click(screen.getByRole("tab", { name: "組織" }));

  it("shows the add-org entry only when onAddOrg is provided and calls it on click", () => {
    const onAddOrg = vi.fn();
    const { rerender } = render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    openOrganizations();
    expect(screen.queryByRole("button", { name: "追加する" })).toBeNull();
    rerender(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        onAddOrg={onAddOrg}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "追加する" }));
    expect(onAddOrg).toHaveBeenCalled();
  });

  it("saves an org color pick and resets to automatic", () => {
    const onSaveColor = vi.fn();
    const onSaveAlias = vi.fn();
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        orgs={["acme"]}
        orgColors={{ acme: "#7aa2f7" }}
        onSaveColor={onSaveColor}
        onSaveAlias={onSaveAlias}
      />,
    );
    openOrganizations();
    const picker = screen.getByLabelText("acme の色") as HTMLInputElement;
    expect(picker.value).toBe("#7aa2f7");
    // A pick commits on blur, not on every intermediate onChange (avoids a write per drag step).
    fireEvent.change(picker, { target: { value: "#ff0000" } });
    expect(onSaveColor).not.toHaveBeenCalled();
    fireEvent.blur(picker);
    expect(onSaveColor).toHaveBeenCalledWith("acme", "#ff0000");

    fireEvent.click(screen.getByRole("button", { name: "自動に戻す" }));
    expect(onSaveColor).toHaveBeenLastCalledWith("acme", "");
  });

  it("labels the color picker by the org alias when one is set", () => {
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        orgs={["acme"]}
        orgAliases={{ acme: "Frontend" }}
        onSaveColor={noop}
        onSaveAlias={noop}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "組織" }));
    expect(screen.getByLabelText("Frontend の色")).toBeTruthy();
  });

  it("saves an alias from the save bar only after it changes from the stored value", () => {
    const onSaveAlias = vi.fn();
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        orgs={["acme"]}
        orgAliases={{ acme: "Frontend" }}
        onSaveColor={noop}
        onSaveAlias={onSaveAlias}
      />,
    );
    openOrganizations();
    const aliasField = screen.getByLabelText(
      "acme の表示名",
    ) as HTMLInputElement;
    expect(aliasField.value).toBe("Frontend");
    const save = screen.getByRole("button", {
      name: "保存",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(aliasField, { target: { value: "FE" } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(onSaveAlias).toHaveBeenCalledWith("acme", "FE");
  });
});

describe("SettingsModal Developer tab", () => {
  const openDeveloper = () =>
    fireEvent.click(screen.getByRole("tab", { name: "開発者向け" }));

  it("keeps the Developer tab available even without renderer wiring", () => {
    render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    openDeveloper();
    expect(screen.getByRole("tab", { name: "開発者向け" })).toBeTruthy();
    expect(screen.queryByLabelText("描画方式")).toBeNull();
  });

  it("switches server.log and operations.log from the Developer tab", () => {
    const onSetServerLogEnabled = vi.fn();
    const onSetOperationsLogEnabled = vi.fn();
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        serverLogEnabled={false}
        operationsLogEnabled={true}
        onSetServerLogEnabled={onSetServerLogEnabled}
        onSetOperationsLogEnabled={onSetOperationsLogEnabled}
      />,
    );
    openDeveloper();
    const server = screen.getByRole("switch", {
      name: "server.log",
    }) as HTMLInputElement;
    expect(server.checked).toBe(false);
    fireEvent.click(server);
    expect(onSetServerLogEnabled).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole("switch", { name: "operations.log" }));
    expect(onSetOperationsLogEnabled).toHaveBeenCalledWith(false);
  });

  it("switches the renderer via the Developer tab dropdown", () => {
    const onSetRenderer = vi.fn();
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        renderer="webgl"
        onSetRenderer={onSetRenderer}
      />,
    );
    openDeveloper();
    const select = screen.getByLabelText("描画方式") as HTMLSelectElement;
    expect(select.value).toBe("webgl");
    fireEvent.change(select, { target: { value: "dom" } });
    expect(onSetRenderer).toHaveBeenCalledWith("dom");
  });

  it("shows the DevTools button only when onOpenDevtools is provided", () => {
    const onOpenDevtools = vi.fn();
    const { rerender } = render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        renderer="webgl"
        onSetRenderer={noop}
      />,
    );
    openDeveloper();
    expect(
      screen.queryByRole("button", { name: "WebViewの開発者ツールを開く" }),
    ).toBeNull();
    rerender(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        renderer="webgl"
        onSetRenderer={noop}
        onOpenDevtools={onOpenDevtools}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "WebViewの開発者ツールを開く" }),
    );
    expect(onOpenDevtools).toHaveBeenCalledOnce();
  });

  it("calls onOpenDebugPanel when the debug-panel button is clicked", () => {
    const onOpenDebugPanel = vi.fn();
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        renderer="webgl"
        onSetRenderer={noop}
        onOpenDebugPanel={onOpenDebugPanel}
      />,
    );
    openDeveloper();
    fireEvent.click(
      screen.getByRole("button", { name: "デバッグパネルを開く" }),
    );
    expect(onOpenDebugPanel).toHaveBeenCalledOnce();
  });
});

describe("SettingsModal Claude Code integration", () => {
  const status = {
    hooksRegistered: false,
    statusLineRegistered: false,
    statusLineConflict: false,
  };

  it("hides the integration toggle when status or handler is absent", () => {
    render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    expect(screen.queryByText("Claude Codeと連携")).toBeNull();
    expect(screen.queryByRole("tab", { name: "Claude Code" })).toBeNull();
  });

  it("puts the integration switch on the Claude Code tab, not on General", () => {
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        hooksStatus={status}
        onSetHooksRegistered={noop}
      />,
    );
    expect(
      screen.queryByRole("switch", { name: "Claude Codeと連携" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Claude Code" }));
    expect(
      screen.getByRole("switch", { name: "Claude Codeと連携" }),
    ).toBeTruthy();
  });

  it("reflects fully-registered as checked and toggles register on/off", () => {
    const onSet = vi.fn();
    const { rerender } = render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        hooksStatus={status}
        onSetHooksRegistered={onSet}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "Claude Code" }));
    const toggle = screen.getByRole("switch", {
      name: "Claude Codeと連携",
    }) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    expect(onSet).toHaveBeenCalledWith(true);

    rerender(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        hooksStatus={{
          hooksRegistered: true,
          statusLineRegistered: true,
          statusLineConflict: false,
        }}
        onSetHooksRegistered={onSet}
      />,
    );
    expect(
      (
        screen.getByRole("switch", {
          name: "Claude Codeと連携",
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
  });

  it("surfaces the wrap notice when a foreign statusLine conflicts", () => {
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        hooksStatus={{ ...status, statusLineConflict: true }}
        onSetHooksRegistered={noop}
      />,
    );
    expect(
      screen.getByText(
        "すでにstatusLineがあります。オンにすると、それも残したまま登録します。",
      ),
    ).toBeTruthy();
  });

  it("shows the footer-threshold editor only when its handler is wired", () => {
    const { rerender } = render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    expect(screen.queryByText("色が変わる値")).toBeNull();

    rerender(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        footerThresholds={DEFAULT_FOOTER_THRESHOLDS}
        onSaveFooterThresholds={noop}
      />,
    );
    expect(screen.getByText("色が変わる値")).toBeTruthy();
  });

  it("shows the notifications section only when its handler is wired", () => {
    const { rerender } = render(
      <SettingsModal language="ja" onSaveLanguage={noop} onClose={noop} />,
    );
    expect(screen.queryByLabelText("通知を表示")).toBeNull();

    rerender(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        notificationSettings={DEFAULT_NOTIFICATION_SETTINGS}
        onSetNotifications={noop}
      />,
    );
    expect(screen.getByLabelText("通知を表示")).toBeTruthy();
    expect(screen.getByLabelText("サブエージェントの開始 — 通知")).toBeTruthy();
    expect(screen.getByLabelText("サブエージェントの開始 — 音")).toBeTruthy();
  });

  it("toggling a category's show/sound persists the whole settings object", () => {
    const onSetNotifications = vi.fn();
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        notificationSettings={DEFAULT_NOTIFICATION_SETTINGS}
        onSetNotifications={onSetNotifications}
      />,
    );
    fireEvent.click(screen.getByLabelText("サブエージェントの開始 — 音"));
    expect(onSetNotifications).toHaveBeenCalledWith({
      ...DEFAULT_NOTIFICATION_SETTINGS,
      categories: {
        ...DEFAULT_NOTIFICATION_SETTINGS.categories,
        subagentStart: {
          ...DEFAULT_NOTIFICATION_SETTINGS.categories.subagentStart,
          sound: true,
        },
      },
    });
  });

  it("choosing a category's sound preset persists it", () => {
    const onSetNotifications = vi.fn();
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        notificationSettings={DEFAULT_NOTIFICATION_SETTINGS}
        onSetNotifications={onSetNotifications}
      />,
    );
    fireEvent.change(screen.getByLabelText("完了 — 音の種類"), {
      target: { value: "bell" },
    });
    expect(onSetNotifications).toHaveBeenCalledWith({
      ...DEFAULT_NOTIFICATION_SETTINGS,
      categories: {
        ...DEFAULT_NOTIFICATION_SETTINGS.categories,
        done: {
          ...DEFAULT_NOTIFICATION_SETTINGS.categories.done,
          soundType: "bell",
        },
      },
    });
  });

  it("turning the master off persists enabled:false", () => {
    const onSetNotifications = vi.fn();
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        notificationSettings={DEFAULT_NOTIFICATION_SETTINGS}
        onSetNotifications={onSetNotifications}
      />,
    );
    fireEvent.click(screen.getByLabelText("通知を表示"));
    expect(onSetNotifications).toHaveBeenCalledWith({
      ...DEFAULT_NOTIFICATION_SETTINGS,
      enabled: false,
    });
  });

  it("category toggles are disabled while the master is off", () => {
    render(
      <SettingsModal
        language="ja"
        onSaveLanguage={noop}
        onClose={noop}
        notificationSettings={{
          ...DEFAULT_NOTIFICATION_SETTINGS,
          enabled: false,
        }}
        onSetNotifications={noop}
      />,
    );
    expect(
      (screen.getByLabelText("完了 — 通知") as HTMLInputElement).disabled,
    ).toBe(true);
  });
});
