// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ConversationItem } from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NumberedItem } from "../lib/conversation-window.js";
import { HistoryView } from "./HistoryView.js";

afterEach(cleanup);

const numbered = (...items: ConversationItem[]): NumberedItem[] =>
  items.map((item, number) => ({ number, item }));

function renderView(
  items: NumberedItem[],
  props: Partial<{ reachesFirst: boolean; onClose(): void }> = {},
) {
  const onLoadOlder = vi.fn();
  const onClose = props.onClose ?? vi.fn();
  const view = render(
    <HistoryView
      items={items}
      reachesFirst={props.reachesFirst ?? false}
      loadingOlder={false}
      onLoadOlder={onLoadOlder}
      onClose={onClose}
    />,
  );
  return { ...view, onLoadOlder, onClose };
}

describe("HistoryView", () => {
  it("shows each kind of entry, replies as markdown with raw HTML escaped", () => {
    const { container } = renderView(
      numbered(
        { kind: "prompt", text: "do it", images: 2 },
        { kind: "assistant_text", text: "**done** <img src=x>" },
        { kind: "tool_use", tool: "Bash", text: "ls -la" },
        { kind: "tool_result", text: "a.txt" },
        { kind: "compact", text: "" },
      ),
    );
    expect(screen.getByText("do it")).toBeTruthy();
    expect(
      container.querySelector(".conversation-reply strong")?.textContent,
    ).toBe("done");
    expect(container.querySelector(".conversation-reply img")).toBeNull();
    expect(screen.getByText("Bash")).toBeTruthy();
    expect(screen.getByText("ls -la")).toBeTruthy();
    expect(screen.getByText("a.txt")).toBeTruthy();
    expect(screen.getByText("画像 2 枚")).toBeTruthy();
    expect(screen.getByText("会話を圧縮しました")).toBeTruthy();
  });

  it("shows links to files in a reply without a target, as it has no repo to open them from", () => {
    const { container } = renderView(
      numbered({ kind: "assistant_text", text: "[a](a.md) and [[b]]" }),
    );
    expect(container.querySelector("[href]")).toBeNull();
    expect(container.querySelector(".viewer-link-unresolved")).toBeTruthy();
    expect(container.querySelector(".viewer-wikilink-unresolved")).toBeTruthy();
  });

  it("asks for older entries only when the reader scrolls up to the top, and marks the start once reached", () => {
    const { onLoadOlder, rerender, container } = renderView(
      numbered({ kind: "prompt", text: "a" }),
    );
    const scroll = container.querySelector(
      ".conversation-history-scroll",
    ) as HTMLElement;
    expect(onLoadOlder).not.toHaveBeenCalled();
    fireEvent.wheel(scroll, { deltaY: 40 });
    expect(onLoadOlder).not.toHaveBeenCalled();
    fireEvent.wheel(scroll, { deltaY: -40 });
    expect(onLoadOlder).toHaveBeenCalledTimes(1);
    rerender(
      <HistoryView
        items={numbered({ kind: "prompt", text: "a" })}
        reachesFirst
        loadingOlder={false}
        onLoadOlder={onLoadOlder}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByText("会話の始まり")).toBeTruthy();
  });

  it("returns to the terminal on Escape or the button, and not by scrolling", () => {
    const { container, onClose } = renderView(
      numbered({ kind: "prompt", text: "a" }),
    );
    const scroll = container.querySelector(
      ".conversation-history-scroll",
    ) as HTMLElement;
    fireEvent.wheel(scroll, { deltaY: 40 });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(scroll, { key: "Escape" });
    fireEvent.click(screen.getByText("ターミナルに戻る"));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe("HistoryView stylesheet", () => {
  it("lets the conversation be selected, though the app chrome is not", () => {
    const css = readFileSync(
      join(import.meta.dirname, "..", "styles.css"),
      "utf8",
    );
    const selectable = [...css.matchAll(/([^{}]+)\{[^}]*user-select: text;/g)]
      .flatMap((m) => (m[1] ?? "").split(","))
      .map((selector) => selector.trim());
    expect(selectable).toContain(".conversation-history-scroll");
  });
});
