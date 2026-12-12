// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { CockpitTerminalInfo, PhotoDelivery } from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PhotoPickerModal } from "./PhotoPickerModal.js";

afterEach(cleanup);

function terminal(cockpitTerminalId: string, org: string): CockpitTerminalInfo {
  return {
    cockpitTerminalId,
    org,
    name: org,
    state: "idle",
    title: `title ${cockpitTerminalId}`,
  } as CockpitTerminalInfo;
}

const TERMINALS = [
  terminal("a1", "acme"),
  terminal("a2", "acme"),
  terminal("b1", "beta"),
];

function delivery(overrides: Partial<PhotoDelivery> = {}): PhotoDelivery {
  return {
    deliveryId: "d1",
    imageCount: 2,
    recommended: ["b1", "a2"],
    receivedAtMs: 1,
    ...overrides,
  };
}

function open(
  overrides: Partial<PhotoDelivery> = {},
  terminals: CockpitTerminalInfo[] = TERMINALS,
) {
  const onPaste = vi.fn();
  const onPasteNew = vi.fn();
  const onDiscard = vi.fn();
  const picker = (cockpitTerminals: CockpitTerminalInfo[]) => (
    <PhotoPickerModal
      delivery={delivery(overrides)}
      imageUrl={(i) => `/img/${i}`}
      cockpitTerminals={cockpitTerminals}
      orgs={["acme", "beta"]}
      orgColors={{ acme: "#f00" }}
      orgAliases={{ beta: "Beta Inc" }}
      titleOf={(t) => t.title ?? t.name}
      onPaste={onPaste}
      onPasteNew={onPasteNew}
      onDiscard={onDiscard}
    />
  );
  const { rerender } = render(picker(terminals));
  return {
    onPaste,
    onPasteNew,
    onDiscard,
    list: screen.getByRole("listbox"),
    update: (next: CockpitTerminalInfo[]) => rerender(picker(next)),
  };
}

const thumbnails = () => [
  ...document.querySelectorAll<HTMLImageElement>(".photo-picker-thumbnail"),
];

const optionTitles = () =>
  [
    ...document.querySelectorAll(
      ".photo-picker-terminal:not(.photo-picker-new)",
    ),
  ].map((o) => o.textContent);

const newTerminalRow = () =>
  document.querySelector<HTMLElement>(".photo-picker-new");

describe("PhotoPickerModal", () => {
  it("shows a thumbnail per photo and opens on the first recommendation, so Enter alone pastes there", async () => {
    const { onPaste, list } = open();
    expect(thumbnails().map((i) => i.getAttribute("src"))).toEqual([
      "/img/0",
      "/img/1",
    ]);
    expect(optionTitles()).toEqual(["title b1", "title a2"]);
    await waitFor(() => expect(document.activeElement).toBe(list));
    fireEvent.keyDown(list, { key: "Enter" });
    expect(onPaste).toHaveBeenCalledWith("b1");
  });

  it("lists the recommendations first, then each org with its alias", () => {
    open();
    const groups = screen.getAllByRole("button", { pressed: false });
    const pressed = screen.getByRole("button", { pressed: true });
    expect(pressed.textContent).toContain("★");
    expect(groups.map((g) => g.textContent)).toEqual(["acme", "Beta Inc"]);
  });

  it("moves with the arrow keys before pasting", () => {
    const { onPaste, list } = open();
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(onPaste).toHaveBeenLastCalledWith("a2");
    fireEvent.keyDown(list, { key: "ArrowRight" });
    expect(optionTitles()).toEqual(["title a1", "title a2"]);
    fireEvent.keyDown(list, { key: "Enter" });
    expect(onPaste).toHaveBeenLastCalledWith("a1");
  });

  it("switches columns by clicking an org, and pastes a double-clicked terminal", () => {
    const { onPaste } = open();
    fireEvent.click(screen.getByRole("button", { name: "Beta Inc" }));
    expect(optionTitles()).toEqual(["title b1"]);
    fireEvent.doubleClick(screen.getByRole("option", { name: "title b1" }));
    expect(onPaste).toHaveBeenCalledWith("b1");
  });

  it("keeps moving with the arrow keys after a row was clicked", () => {
    const { onPaste } = open();
    const row = screen.getByRole("option", { name: "title b1" });
    fireEvent.click(row);
    fireEvent.keyDown(row, { key: "ArrowDown" });
    fireEvent.keyDown(row, { key: "Enter" });
    expect(onPaste).toHaveBeenCalledWith("a2");
  });

  it("keeps the chosen terminal when a column before it closes while choosing", () => {
    const withGamma = [
      ...TERMINALS,
      terminal("c1", "gamma"),
      terminal("c2", "gamma"),
      terminal("d1", "delta"),
    ];
    const { onPaste, list, update } = open({ recommended: [] }, withGamma);
    fireEvent.keyDown(list, { key: "ArrowRight" });
    fireEvent.keyDown(list, { key: "ArrowRight" });
    fireEvent.keyDown(list, { key: "ArrowDown" });
    update(withGamma.filter((t) => t.org !== "beta"));
    fireEvent.keyDown(list, { key: "Enter" });
    expect(onPaste).toHaveBeenCalledWith("c2");
  });

  it("shows at most six thumbnails and counts the rest", () => {
    open({ imageCount: 9 });
    expect(thumbnails()).toHaveLength(6);
    expect(screen.getByText("+3")).toBeTruthy();
  });

  it("starts on the first org when nothing is recommended", () => {
    open({ recommended: [] });
    expect(optionTitles()).toEqual(["title a1", "title a2"]);
  });

  it("says why the last paste was refused", () => {
    render(
      <PhotoPickerModal
        delivery={delivery()}
        imageUrl={() => ""}
        cockpitTerminals={TERMINALS}
        orgs={[]}
        orgColors={{}}
        orgAliases={{}}
        titleOf={(t) => t.name}
        refusal="closed"
        onPaste={vi.fn()}
        onPasteNew={vi.fn()}
        onDiscard={vi.fn()}
      />,
    );
    expect(screen.getByRole("alert").textContent).toBe("closed");
  });

  it("opens a new terminal in the shown org from the row under its terminals", () => {
    const { onPaste, onPasteNew, list } = open();
    fireEvent.keyDown(list, { key: "ArrowRight" });
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(newTerminalRow()?.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(list, { key: "Enter" });
    expect(onPasteNew).toHaveBeenCalledWith("acme");
    expect(onPaste).not.toHaveBeenCalled();
  });

  it("opens the new terminal in the org picked from the dropdown, which keeps its own arrow keys", () => {
    const { onPasteNew } = open();
    const row = newTerminalRow();
    if (row === null) throw new Error("no new terminal row");
    fireEvent.click(row);
    const select = screen.getByRole("combobox");
    expect((select as HTMLSelectElement).value).toBe("beta");
    fireEvent.change(select, { target: { value: "acme" } });
    fireEvent.keyDown(select, { key: "ArrowUp" });
    expect(row.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(select, { key: "Enter" });
    expect(onPasteNew).toHaveBeenCalledWith("acme");
  });

  it("opens a new terminal on Enter from the dropdown even when it was reached with Tab", () => {
    const { onPaste, onPasteNew } = open();
    const select = screen.getByRole("combobox");
    fireEvent.focus(select);
    fireEvent.keyDown(select, { key: "Enter" });
    expect(onPasteNew).toHaveBeenCalledWith("beta");
    expect(onPaste).not.toHaveBeenCalled();
  });

  it("still pastes into the chosen terminal when Tab passes the dropdown on the way to Paste", () => {
    const { onPaste, onPasteNew } = open();
    fireEvent.focus(screen.getByRole("combobox"));
    fireEvent.click(
      document.querySelector(".photo-picker-paste") as HTMLElement,
    );
    expect(onPaste).toHaveBeenCalledWith("b1");
    expect(onPasteNew).not.toHaveBeenCalled();
  });

  it("keeps an org picked in one column's row to that column", () => {
    const { onPasteNew, list } = open();
    const row = newTerminalRow();
    if (row === null) throw new Error("no new terminal row");
    fireEvent.click(row);
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "acme" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Beta Inc" }));
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(onPasteNew).toHaveBeenCalledWith("beta");
  });

  it("offers only a new terminal, in the first org, when none is open", () => {
    const { onPasteNew, list } = open({ recommended: [] }, []);
    expect(optionTitles()).toEqual([]);
    expect(screen.queryAllByRole("button", { pressed: true })).toEqual([]);
    fireEvent.keyDown(list, { key: "Enter" });
    expect(onPasteNew).toHaveBeenCalledWith("acme");
  });

  it("throws the photos away when closed", () => {
    const { onDiscard } = open();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });
});
