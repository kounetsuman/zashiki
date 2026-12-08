// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ConversationItem } from "@zashiki/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NumberedItem } from "../lib/conversation-window.js";
import { GESTURE_PAUSE_MS } from "../lib/opening-gesture.js";
import { HistoryView } from "./HistoryView.js";

beforeEach(() => vi.useFakeTimers({ toFake: ["performance"] }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const pauseTheWheel = (): void => {
  vi.advanceTimersByTime(GESTURE_PAUSE_MS);
};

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

  it("asks for older entries only when the reader scrolls up to the top, and marks the start once reached", () => {
    const { onLoadOlder, rerender, container } = renderView(
      numbered({ kind: "prompt", text: "a" }),
    );
    const scroll = container.querySelector(
      ".conversation-history-scroll",
    ) as HTMLElement;
    expect(onLoadOlder).not.toHaveBeenCalled();
    pauseTheWheel();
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
    pauseTheWheel();
    fireEvent.wheel(scroll, { deltaY: -40 });
    expect(onClose).toHaveBeenCalledTimes(2);
    Object.defineProperty(scroll, "scrollTop", {
      value: -200,
      configurable: true,
    });
    fireEvent.wheel(scroll, { deltaY: 40 });
    expect(onClose).toHaveBeenCalledTimes(2);
    Object.defineProperty(scroll, "scrollTop", {
      value: 0,
      configurable: true,
    });
    fireEvent.wheel(scroll, { deltaY: 40 });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("lets the wheel gesture that opened it run out without scrolling it or loading older entries", () => {
    const onClose = vi.fn();
    const { container, onLoadOlder } = renderView(
      numbered({ kind: "prompt", text: "a" }),
      { onClose },
    );
    const scroll = container.querySelector(
      ".conversation-history-scroll",
    ) as HTMLElement;
    for (let i = 0; i < 60; i++) {
      vi.advanceTimersByTime(16);
      const swallowed = !fireEvent.wheel(scroll, { deltaY: -2000 });
      expect(swallowed).toBe(true);
    }
    expect(onLoadOlder).not.toHaveBeenCalled();
    pauseTheWheel();
    expect(fireEvent.wheel(scroll, { deltaY: -40 })).toBe(true);
    expect(onLoadOlder).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });
});
