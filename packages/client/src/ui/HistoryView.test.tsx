// @vitest-environment jsdom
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

  it("asks for older entries while near the top, and marks the start once reached", () => {
    const { onLoadOlder, rerender } = renderView(
      numbered({ kind: "prompt", text: "a" }),
    );
    expect(onLoadOlder).toHaveBeenCalled();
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

  it("returns to the terminal on Escape, the button, or a wheel down past the newest end", () => {
    const onClose = vi.fn();
    const { container } = renderView(numbered({ kind: "prompt", text: "a" }), {
      onClose,
    });
    const scroll = container.querySelector(
      ".conversation-history-scroll",
    ) as HTMLElement;
    fireEvent.keyDown(scroll, { key: "Escape" });
    fireEvent.click(screen.getByText("ターミナルに戻る"));
    fireEvent.wheel(scroll, { deltaY: -40 });
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.wheel(scroll, { deltaY: 40 });
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
