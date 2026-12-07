// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CockpitTerminalInfo } from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Tab } from "../tabs/tab-model.js";
import { TabBar } from "./TabBar.js";

const SID = "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f";
const SID2 = "11111111-2222-4333-8444-555566667777";
const KEY = `session:${SID}`;
const KEY2 = `session:${SID2}`;

const session: CockpitTerminalInfo = {
  cockpitTerminalId: SID,
  name: "myrepo",
  org: "o",
  repo: "myrepo",
  state: "idle",
  title: "最初のプロンプト",
  sid: SID,
  active: true,
};

const s = (id: string): Tab => ({ kind: "session", id });

afterEach(cleanup);

describe("TabBar", () => {
  it("renders nothing when there are no tabs (the empty state is the caller's responsibility)", () => {
    const { container } = render(
      <TabBar
        tabs={[]}
        activeKey={null}
        cockpitTerminals={[]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders the title for a session tab via resolveTitle", () => {
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByText("最初のプロンプト")).toBeTruthy();
  });

  it("resolves manually edited titles for all tabs", () => {
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{ [SID]: { title: "手動名", name: "myrepo" } }}
        onActivate={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByText("手動名")).toBeTruthy();
  });

  it("shows the full text on hover via the title attribute even when truncated by tab width", () => {
    const longTitle =
      "とても長いセッションタイトルなのでタブ幅では省略されるはず";
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[{ ...session, title: longTitle }]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByRole("tab").getAttribute("title")).toBe(longTitle);
  });

  it("keeps the full path in title for a viewer tab", () => {
    const rel = "very/deeply/nested/path/to/some-long-file-name.md";
    const e = (id: string): Tab => ({ kind: "viewer", id });
    render(
      <TabBar
        tabs={[e(`/repo\n${rel}`)]}
        activeKey={`viewer:/repo\n${rel}`}
        cockpitTerminals={[]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByRole("tab").getAttribute("title")).toBe(rel);
  });

  it("adds aria-selected to the active tab", () => {
    render(
      <TabBar
        tabs={[s(SID), s(SID2)]}
        activeKey={KEY2}
        cockpitTerminals={[
          session,
          { ...session, cockpitTerminalId: SID2, title: "二番目" },
        ]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByRole("tab", { selected: true }).textContent).toContain(
      "二番目",
    );
  });

  it("calls onActivate(key) on clicking the tab body", () => {
    const onActivate = vi.fn();
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={null}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        onActivate={onActivate}
        onClose={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole("tab"));
    expect(onActivate).toHaveBeenCalledWith(KEY);
  });

  it("calls onClose(key) on ✕ click without calling onActivate (propagation stopped)", () => {
    const onActivate = vi.fn();
    const onClose = vi.fn();
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        onActivate={onActivate}
        onClose={onClose}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "最初のプロンプト のタブを閉じる" }),
    );
    expect(onClose).toHaveBeenCalledWith(KEY);
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("falls back to the id as the label when the session is not in the list", () => {
    render(
      <TabBar
        tabs={[s("@9")]}
        activeKey="session:@9"
        cockpitTerminals={[]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByText("@9")).toBeTruthy();
  });

  it("gives a session tab an org-color dot (the org name is confirmable via title)", () => {
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[{ ...session, org: "whiskey" }]}
        conversationTitles={{}}
        orgColors={{ whiskey: "#123456" }}
        onActivate={() => undefined}
        onClose={() => undefined}
      />,
    );
    const dot = screen.getByTitle("whiskey");
    expect(dot.className).toContain("tab-org-dot");
    expect((dot as HTMLElement).style.backgroundColor).toBe("rgb(18, 52, 86)");
  });

  it("colors the active tab's top border and the full-width tab-bar bottom line with the org color", () => {
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[{ ...session, org: "whiskey" }]}
        conversationTitles={{}}
        orgColors={{ whiskey: "#123456" }}
        onActivate={() => undefined}
        onClose={() => undefined}
      />,
    );
    // Top border: the active tab only. Bottom line: the whole tab bar, not the tab.
    const tab = screen.getByTitle("whiskey").closest(".tab") as HTMLElement;
    expect(tab.style.borderTopColor).toBe("rgb(18, 52, 86)");
    expect(tab.style.borderBottomColor).toBe("");
    const tabBar = screen.getByRole("tablist");
    expect(tabBar.style.borderBottomColor).toBe("rgb(18, 52, 86)");
  });

  it("does not apply an org border color to an inactive session tab", () => {
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={null}
        cockpitTerminals={[{ ...session, org: "whiskey" }]}
        conversationTitles={{}}
        orgColors={{ whiskey: "#123456" }}
        onActivate={() => undefined}
        onClose={() => undefined}
      />,
    );
    const tab = screen.getByTitle("whiskey").closest(".tab") as HTMLElement;
    expect(tab.style.borderTopColor).toBe("");
    expect(tab.style.borderBottomColor).toBe("");
    expect(screen.getByRole("tablist").style.borderBottomColor).toBe("");
  });

  it("enters rename editing on double-click and calls onRename(cockpitTerminalId, name, value) on Enter", () => {
    const onRename = vi.fn();
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onRename={onRename}
      />,
    );
    fireEvent.doubleClick(screen.getByRole("tab"));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "新しい名前" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRename).toHaveBeenCalledWith(SID, "myrepo", "新しい名前");
  });

  it("marks the tab being renamed, so a shrunken pinned tab holds its width for the input", () => {
    const { container } = render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        pinnedKeys={new Set([KEY])}
        onActivate={() => undefined}
        onClose={() => undefined}
        onRename={vi.fn()}
      />,
    );
    expect(container.querySelector(".tab-editing")).toBeNull();
    fireEvent.doubleClick(screen.getByRole("tab"));
    expect(container.querySelector(".tab-editing")).not.toBeNull();
  });

  it("does not allow rename for a non-UUID window (unbound/plain-shell)", () => {
    const onRename = vi.fn();
    render(
      <TabBar
        tabs={[s("shell:0:myrepo")]}
        activeKey="session:shell:0:myrepo"
        cockpitTerminals={[{ ...session, cockpitTerminalId: "shell:0:myrepo" }]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onRename={onRename}
      />,
    );
    fireEvent.doubleClick(screen.getByRole("tab"));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onRename).not.toHaveBeenCalled();
  });

  it("allows rename for a UUID window even when claude is not detected (state no_claude, sid absent)", () => {
    const onRename = vi.fn();
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[{ ...session, state: "no_claude", sid: undefined }]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onRename={onRename}
      />,
    );
    fireEvent.doubleClick(screen.getByRole("tab"));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "終了後に改名" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRename).toHaveBeenCalledWith(SID, "myrepo", "終了後に改名");
  });

  it("cancels on Escape during rename editing without calling onRename", () => {
    const onRename = vi.fn();
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onRename={onRename}
      />,
    );
    fireEvent.doubleClick(screen.getByRole("tab"));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "捨てる" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("commits the rename on blur as well", () => {
    const onRename = vi.fn();
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onRename={onRename}
      />,
    );
    fireEvent.doubleClick(screen.getByRole("tab"));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "blur 確定" } });
    fireEvent.blur(input);
    expect(onRename).toHaveBeenCalledWith(SID, "myrepo", "blur 確定");
  });

  it("does not commit the rename on the IME composition-confirming Enter (isComposing)", () => {
    const onRename = vi.fn();
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onRename={onRename}
      />,
    );
    fireEvent.doubleClick(screen.getByRole("tab"));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "へんかん" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onRename).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRename).toHaveBeenCalledWith(SID, "myrepo", "へんかん");
  });

  it("does not commit the rename when blur follows an Escape cancel (does not save a discarded draft)", () => {
    const onRename = vi.fn();
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onRename={onRename}
      />,
    );
    fireEvent.doubleClick(screen.getByRole("tab"));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "捨てる" } });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.blur(input);
    expect(onRename).not.toHaveBeenCalled();
  });

  it("does not spuriously commit when the tab is pruned away during editing (does not call rename)", () => {
    const onRename = vi.fn();
    const { rerender } = render(
      <TabBar
        tabs={[s(SID), s(SID2)]}
        activeKey={KEY}
        cockpitTerminals={[
          session,
          { ...session, cockpitTerminalId: SID2, sid: SID2, name: "other" },
        ]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onRename={onRename}
      />,
    );
    fireEvent.doubleClick(screen.getAllByRole("tab")[0] as HTMLElement);
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "@1 のタイトル" },
    });
    // @1 disappears on another client (prune) -> even if the input's unmount blur runs, it must not mistakenly commit
    rerender(
      <TabBar
        tabs={[s(SID2)]}
        activeKey={KEY2}
        cockpitTerminals={[
          { ...session, cockpitTerminalId: SID2, sid: SID2, name: "other" },
        ]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onRename={onRename}
      />,
    );
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("calls onReorder(from, to) when dragging a tab and dropping it on another tab", () => {
    const onReorder = vi.fn();
    render(
      <TabBar
        tabs={[s(SID), s(SID2)]}
        activeKey={KEY}
        cockpitTerminals={[
          session,
          { ...session, cockpitTerminalId: SID2, title: "二番目" },
        ]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onReorder={onReorder}
      />,
    );
    const tabEls = screen
      .getAllByRole("tab")
      .map((el) => el.closest(".tab") as HTMLElement);
    const tab1 = tabEls[0] as HTMLElement;
    const tab2 = tabEls[1] as HTMLElement;
    fireEvent.dragStart(tab1);
    fireEvent.dragOver(tab2);
    fireEvent.drop(tab2);
    expect(onReorder).toHaveBeenCalledWith(KEY, KEY2);
  });

  it("suppresses the default on dragEnter/dragOver over another tab to satisfy the drop-target contract (assuming WebKit fires drop)", () => {
    render(
      <TabBar
        tabs={[s(SID), s(SID2)]}
        activeKey={KEY}
        cockpitTerminals={[
          session,
          { ...session, cockpitTerminalId: SID2, title: "二番目" },
        ]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onReorder={() => undefined}
      />,
    );
    const tabEls = screen
      .getAllByRole("tab")
      .map((el) => el.closest(".tab") as HTMLElement);
    const tab1 = tabEls[0] as HTMLElement;
    const tab2 = tabEls[1] as HTMLElement;
    fireEvent.dragStart(tab1);
    // fireEvent returns false if preventDefault was called. WebKit won't fire drop
    // unless both dragenter/dragover are suppressed (Apple Safari DnD guide).
    expect(fireEvent.dragEnter(tab2)).toBe(false);
    expect(fireEvent.dragOver(tab2)).toBe(false);
    expect(tab2.className).toContain("tab-drag-over");
  });

  it("does not call onReorder when dropping on the same tab", () => {
    const onReorder = vi.fn();
    render(
      <TabBar
        tabs={[s(SID), s(SID2)]}
        activeKey={KEY}
        cockpitTerminals={[
          session,
          { ...session, cockpitTerminalId: SID2, title: "二番目" },
        ]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onReorder={onReorder}
      />,
    );
    const tab1 = screen.getAllByRole("tab")[0]?.closest(".tab") as HTMLElement;
    fireEvent.dragStart(tab1);
    fireEvent.drop(tab1);
    expect(onReorder).not.toHaveBeenCalled();
  });

  it("does not call onReorder on a drop without a drag start (equivalent to an external drag)", () => {
    const onReorder = vi.fn();
    render(
      <TabBar
        tabs={[s(SID), s(SID2)]}
        activeKey={KEY}
        cockpitTerminals={[
          session,
          { ...session, cockpitTerminalId: SID2, title: "二番目" },
        ]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onReorder={onReorder}
      />,
    );
    const tab2 = screen.getAllByRole("tab")[1]?.closest(".tab") as HTMLElement;
    fireEvent.drop(tab2);
    expect(onReorder).not.toHaveBeenCalled();
  });

  it("does not make tabs draggable when onReorder is not provided (reordering disabled)", () => {
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
      />,
    );
    const tab = screen.getByRole("tab").closest(".tab") as HTMLElement;
    expect(tab.getAttribute("draggable")).toBe("false");
  });

  it("keeps editing across a detected-sid change under the same cockpitTerminalId (the title is keyed by the stable cockpitTerminalId, not the transient sid)", () => {
    const onRename = vi.fn();
    const { rerender } = render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onRename={onRename}
      />,
    );
    fireEvent.doubleClick(screen.getByRole("tab"));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "編集中の下書き" },
    });
    // The detected sid changes (e.g. claude restarted) but the cockpitTerminalId is unchanged.
    rerender(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[{ ...session, sid: SID2 }]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onRename={onRename}
      />,
    );
    const input = screen.queryByRole("textbox") as HTMLInputElement | null;
    expect(input).not.toBeNull();
    fireEvent.keyDown(input as HTMLInputElement, { key: "Enter" });
    expect(onRename).toHaveBeenCalledWith(SID, "myrepo", "編集中の下書き");
  });

  it("right-clicking a session tab with a sid and choosing 'Duplicate session' calls onDuplicate", () => {
    const onDuplicate = vi.fn();
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[
          { ...session, sid: "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f" },
        ]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onDuplicate={onDuplicate}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("tab"));
    const item = screen.getByRole("menuitem", {
      name: "セッションを複製",
    });
    expect((item as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(item);
    expect(onDuplicate).toHaveBeenCalledWith(SID);
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("disables the duplicate item for a session tab without a sid", () => {
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[{ ...session, sid: undefined }]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onDuplicate={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("tab"));
    const item = screen.getByRole("menuitem", {
      name: "セッションを複製",
    });
    expect((item as HTMLButtonElement).disabled).toBe(true);
  });

  it("right-clicking a session tab with a sid and choosing 'Copy Claude Code session ID' calls onCopySessionId", () => {
    const onCopySessionId = vi.fn();
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onCopySessionId={onCopySessionId}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("tab"));
    const item = screen.getByRole("menuitem", {
      name: "Claude Code セッションIDをコピー",
    });
    expect((item as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(item);
    expect(onCopySessionId).toHaveBeenCalledWith(SID);
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("disables the copy-session-id item for a session tab without a sid", () => {
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[{ ...session, sid: undefined }]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onCopySessionId={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("tab"));
    const item = screen.getByRole("menuitem", {
      name: "Claude Code セッションIDをコピー",
    });
    expect((item as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows close, close all, duplicate and copy items for a session tab when all handlers are provided", () => {
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onCloseAll={vi.fn()}
        onDuplicate={vi.fn()}
        onCopySessionId={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("tab"));
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(
      [
        "閉じる",
        "全て閉じる",
        "セッションを複製",
        "Claude Code セッションIDをコピー",
      ],
    );
  });

  it("right-clicking a tab and choosing 'Close' calls onClose(key) and closes the menu", () => {
    const onClose = vi.fn();
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={onClose}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("tab"));
    fireEvent.click(screen.getByRole("menuitem", { name: "閉じる" }));
    expect(onClose).toHaveBeenCalledWith(KEY);
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("right-clicking a tab and choosing 'Close all tabs' calls onCloseAll", () => {
    const onCloseAll = vi.fn();
    render(
      <TabBar
        tabs={[s(SID), s(SID2)]}
        activeKey={KEY}
        cockpitTerminals={[
          session,
          { ...session, cockpitTerminalId: SID2, title: "二番目" },
        ]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onCloseAll={onCloseAll}
      />,
    );
    fireEvent.contextMenu(
      screen.getByText("二番目").closest(".tab") as Element,
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "全て閉じる" }));
    expect(onCloseAll).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("hides 'Close all tabs' when onCloseAll is not provided but still shows 'Close'", () => {
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("tab"));
    expect(screen.getByRole("menuitem", { name: "閉じる" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "全て閉じる" })).toBeNull();
  });

  it("shows close / close all on a viewer tab but not the session-only duplicate / copy items", () => {
    const viewerId = "/repo\nsrc/main.ts";
    const e = (id: string): Tab => ({ kind: "viewer", id });
    render(
      <TabBar
        tabs={[e(viewerId)]}
        activeKey={`viewer:${viewerId}`}
        cockpitTerminals={[]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onCloseAll={vi.fn()}
        onDuplicate={vi.fn()}
        onCopySessionId={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("tab"));
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(
      ["閉じる", "全て閉じる"],
    );
  });

  it("closes a viewer tab via 'Close' with its composite viewer key", () => {
    const onClose = vi.fn();
    const viewerId = "/repo\nsrc/main.ts";
    const e = (id: string): Tab => ({ kind: "viewer", id });
    render(
      <TabBar
        tabs={[e(viewerId)]}
        activeKey={`viewer:${viewerId}`}
        cockpitTerminals={[]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={onClose}
        onCloseAll={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("tab"));
    fireEvent.click(screen.getByRole("menuitem", { name: "閉じる" }));
    expect(onClose).toHaveBeenCalledWith(`viewer:${viewerId}`);
  });

  it("shows the file actions on a repo viewer tab and copies the absolute path", () => {
    const onCopyFilePath = vi.fn();
    const viewerId = "/repo\nsrc/main.ts";
    const e = (id: string): Tab => ({ kind: "viewer", id });
    render(
      <TabBar
        tabs={[e(viewerId)]}
        activeKey={`viewer:${viewerId}`}
        cockpitTerminals={[]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onRevealFile={vi.fn()}
        onCopyFilePath={onCopyFilePath}
        onRenameFile={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("tab"));
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(
      ["閉じる", "Finderで表示", "絶対パスをコピー", "名前を変更"],
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "絶対パスをコピー" }));
    expect(onCopyFilePath).toHaveBeenCalledWith("/repo", "src/main.ts");
  });

  it("hides the file actions on an external viewer tab (no repo path to act on)", () => {
    const externalId = "\nREADME.md";
    const e = (id: string): Tab => ({ kind: "viewer", id });
    render(
      <TabBar
        tabs={[e(externalId)]}
        activeKey={`viewer:${externalId}`}
        cockpitTerminals={[]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onRevealFile={vi.fn()}
        onCopyFilePath={vi.fn()}
        onRenameFile={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("tab"));
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(
      ["閉じる"],
    );
  });

  it("renders the Memo tab without a close button and hides its dirty dot when clean", () => {
    const m = (): Tab => ({ kind: "memo", id: "memo" });
    const { container } = render(
      <TabBar
        tabs={[m()]}
        activeKey="memo:memo"
        cockpitTerminals={[]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByText("Memo")).toBeTruthy();
    expect(container.querySelector(".tab-close")).toBeNull();
    // The dot's slot stays in the layout (keeping the tab width constant); only its
    // visibility is toggled off via tab-dirty-hidden when clean.
    expect(
      container.querySelector(".tab-dirty.tab-dirty-hidden"),
    ).not.toBeNull();
  });

  it("shows the dirty dot on the Memo tab when memoDirty is true", () => {
    const m = (): Tab => ({ kind: "memo", id: "memo" });
    const { container } = render(
      <TabBar
        tabs={[m()]}
        activeKey="memo:memo"
        cockpitTerminals={[]}
        conversationTitles={{}}
        memoDirty
        onActivate={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(container.querySelector(".tab-dirty")).not.toBeNull();
    expect(container.querySelector(".tab-dirty.tab-dirty-hidden")).toBeNull();
    expect(container.querySelector(".tab-close")).toBeNull();
  });

  it("passes the cockpitTerminalId of the right-clicked window when there are multiple tabs (no mix-up)", () => {
    const onDuplicate = vi.fn();
    render(
      <TabBar
        tabs={[s(SID), s(SID2)]}
        activeKey={KEY}
        cockpitTerminals={[
          { ...session, sid: "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f" },
          {
            ...session,
            cockpitTerminalId: SID2,
            title: "二番目",
            sid: "11111111-2222-3333-4444-555555555555",
          },
        ]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onDuplicate={onDuplicate}
      />,
    );
    fireEvent.contextMenu(
      screen.getByText("二番目").closest(".tab") as Element,
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "セッションを複製" }));
    expect(onDuplicate).toHaveBeenCalledWith(SID2);
  });
});

describe("TabBar pinning", () => {
  const memoTab: Tab = { kind: "memo", id: "memo" };

  it("offers 'Pin' for an unpinned tab and calls onPin with its key", () => {
    const onPin = vi.fn();
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onPin={onPin}
        onUnpin={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("tab"));
    fireEvent.click(screen.getByRole("menuitem", { name: "ピン留め" }));
    expect(onPin).toHaveBeenCalledWith(KEY);
  });

  it("offers 'Unpin' (not 'Pin') for an already-pinned tab", () => {
    render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        pinnedKeys={new Set([KEY])}
        onActivate={() => undefined}
        onClose={() => undefined}
        onPin={vi.fn()}
        onUnpin={vi.fn()}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("tab"));
    expect(
      screen.getByRole("menuitem", { name: "ピン留めを解除" }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "ピン留め" })).toBeNull();
  });

  it("renders a pinned tab in the fixed strip with a pin button that unpins on click", () => {
    const onUnpin = vi.fn();
    const { container } = render(
      <TabBar
        tabs={[s(SID), s(SID2)]}
        activeKey={KEY}
        cockpitTerminals={[
          session,
          { ...session, cockpitTerminalId: SID2, title: "二番目" },
        ]}
        conversationTitles={{}}
        pinnedKeys={new Set([KEY])}
        onActivate={() => undefined}
        onClose={() => undefined}
        onPin={vi.fn()}
        onUnpin={onUnpin}
      />,
    );
    const pinnedStrip = container.querySelector(
      ".tab-strip-pinned",
    ) as HTMLElement;
    expect(pinnedStrip.querySelector(".tab")).not.toBeNull();
    expect(pinnedStrip.textContent).toContain("最初のプロンプト");
    fireEvent.click(pinnedStrip.querySelector(".tab-pin") as HTMLElement);
    expect(onUnpin).toHaveBeenCalledWith(KEY);
  });

  it("lets the pinned strip take the whole bar when no other tab is open", () => {
    const { container } = render(
      <TabBar
        tabs={[s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        pinnedKeys={new Set([KEY])}
        onActivate={() => undefined}
        onClose={() => undefined}
        onPin={vi.fn()}
        onUnpin={vi.fn()}
      />,
    );
    expect(container.querySelector(".tab-strip-pinned-only")).not.toBeNull();
  });

  it("caps the pinned strip once another tab has to stay reachable beside it", () => {
    const { container } = render(
      <TabBar
        tabs={[s(SID), s(SID2)]}
        activeKey={KEY}
        cockpitTerminals={[
          session,
          { ...session, cockpitTerminalId: SID2, title: "二番目" },
        ]}
        conversationTitles={{}}
        pinnedKeys={new Set([KEY])}
        onActivate={() => undefined}
        onClose={() => undefined}
        onPin={vi.fn()}
        onUnpin={vi.fn()}
      />,
    );
    expect(container.querySelector(".tab-strip-pinned")).not.toBeNull();
    expect(container.querySelector(".tab-strip-pinned-only")).toBeNull();
  });

  it("renders no close button for a pinned tab (it must be unpinned before closing)", () => {
    const { container } = render(
      <TabBar
        tabs={[s(SID), s(SID2)]}
        activeKey={KEY}
        cockpitTerminals={[
          session,
          { ...session, cockpitTerminalId: SID2, title: "二番目" },
        ]}
        conversationTitles={{}}
        pinnedKeys={new Set([KEY])}
        onActivate={() => undefined}
        onClose={() => undefined}
        onPin={vi.fn()}
        onUnpin={vi.fn()}
      />,
    );
    const pinnedTab = container
      .querySelector(".tab-strip-pinned")
      ?.querySelector(".tab") as HTMLElement;
    expect(pinnedTab.querySelector(".tab-close")).toBeNull();
    const scrollTab = container
      .querySelector(".tab-strip-scroll")
      ?.querySelector(".tab") as HTMLElement;
    expect(scrollTab.querySelector(".tab-close")).not.toBeNull();
  });

  it("hides the context-menu 'Close' for a pinned tab (unpin first)", () => {
    render(
      <TabBar
        tabs={[s(SID), s(SID2)]}
        activeKey={KEY}
        cockpitTerminals={[
          session,
          { ...session, cockpitTerminalId: SID2, title: "二番目" },
        ]}
        conversationTitles={{}}
        pinnedKeys={new Set([KEY])}
        onActivate={() => undefined}
        onClose={() => undefined}
        onCloseAll={vi.fn()}
        onPin={vi.fn()}
        onUnpin={vi.fn()}
      />,
    );
    fireEvent.contextMenu(
      screen.getByText("最初のプロンプト").closest(".tab") as Element,
    );
    expect(screen.queryByRole("menuitem", { name: "閉じる" })).toBeNull();
    expect(
      screen.getByRole("menuitem", { name: "ピン留めを解除" }),
    ).toBeTruthy();
  });

  it("does not offer a pin toggle or a pin icon for the Memo tab", () => {
    const { container } = render(
      <TabBar
        tabs={[memoTab, s(SID)]}
        activeKey={KEY}
        cockpitTerminals={[session]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        onPin={vi.fn()}
        onUnpin={vi.fn()}
      />,
    );
    const pinnedStrip = container.querySelector(
      ".tab-strip-pinned",
    ) as HTMLElement;
    expect(pinnedStrip.textContent).toContain("Memo");
    expect(pinnedStrip.querySelector(".tab-pin")).toBeNull();
    fireEvent.contextMenu(screen.getByText("Memo").closest(".tab") as Element);
    expect(screen.queryByRole("menuitem", { name: "ピン留め" })).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "ピン留めを解除" }),
    ).toBeNull();
  });
  it("marks the tab whose terminal is switched to and still loading", () => {
    render(
      <TabBar
        tabs={[s(SID), s(SID2)]}
        activeKey={KEY}
        cockpitTerminals={[
          session,
          { ...session, cockpitTerminalId: SID2, sid: SID2 },
        ]}
        conversationTitles={{}}
        onActivate={() => undefined}
        onClose={() => undefined}
        loadingCockpitTerminalId={SID2}
      />,
    );
    const loading = screen.getAllByRole("status", { name: "読み込み中" });
    expect(loading).toHaveLength(1);
    expect(screen.getAllByRole("tab")[1]?.contains(loading[0] ?? null)).toBe(
      true,
    );
  });
  describe("pop-out", () => {
    function renderBar(onPopOut = vi.fn(), poppedOutIds?: ReadonlySet<string>) {
      render(
        <TabBar
          tabs={[s(SID), s(SID2)]}
          activeKey={KEY}
          cockpitTerminals={[
            session,
            { ...session, cockpitTerminalId: SID2, sid: SID2 },
          ]}
          conversationTitles={{}}
          onActivate={() => undefined}
          onClose={() => undefined}
          onReorder={() => undefined}
          onPopOut={onPopOut}
          poppedOutIds={poppedOutIds}
        />,
      );
      return onPopOut;
    }

    function tabRoot(index: number): HTMLElement {
      return screen.getAllByRole("tab")[index]?.closest(".tab") as HTMLElement;
    }

    // jsdom has no DragEvent, so the coordinates ride on a MouseEvent of the same type.
    function dragEndAt(el: HTMLElement, clientX: number, dropEffect: string) {
      const end = new MouseEvent("dragend", {
        bubbles: true,
        clientX,
        clientY: 10,
        screenX: clientX + 200,
        screenY: 110,
      });
      Object.defineProperty(end, "dataTransfer", { value: { dropEffect } });
      fireEvent(el, end);
    }

    it("carries no text, so other apps refuse a tab let go over them", () => {
      renderBar();
      const types: string[] = [];
      fireEvent.dragStart(screen.getAllByRole("tab")[1] as HTMLElement, {
        dataTransfer: { setData: (type: string) => types.push(type) },
      });
      expect(types).toEqual(["application/x-zashiki-tab"]);
    });

    it("pops a session tab out from its menu", () => {
      const onPopOut = renderBar();
      fireEvent.contextMenu(screen.getAllByRole("tab")[1] as HTMLElement);
      fireEvent.click(
        screen.getByRole("menuitem", { name: "別ウィンドウで開く" }),
      );
      expect(onPopOut).toHaveBeenCalledWith(SID2, null);
    });

    it("pops a session tab out where it was let go outside the window", () => {
      const onPopOut = renderBar();
      dragEndAt(tabRoot(1), window.innerWidth + 40, "none");
      expect(onPopOut).toHaveBeenCalledWith(SID2, {
        x: window.innerWidth + 240,
        y: 110,
      });
    });

    it("keeps a tab let go inside the window", () => {
      const onPopOut = renderBar();
      dragEndAt(tabRoot(1), 40, "none");
      expect(onPopOut).not.toHaveBeenCalled();
    });

    it("dims and marks a popped-out tab", () => {
      renderBar(vi.fn(), new Set([SID2]));
      expect(tabRoot(1).classList.contains("tab-popped-out")).toBe(true);
      expect(tabRoot(0).classList.contains("tab-popped-out")).toBe(false);
      expect(
        screen.getAllByRole("img", { name: "別ウィンドウで表示中" }),
      ).toHaveLength(1);
    });
  });
});
