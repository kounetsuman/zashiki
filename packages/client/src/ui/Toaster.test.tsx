// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { Notification } from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Toaster, toastTitleText, visibleToasts } from "./Toaster.js";
import { TOAST_ENTER_MS, TOAST_EXIT_MS } from "./toast-motion.js";

afterEach(cleanup);

function note(over: Partial<Notification> = {}): Notification {
  return {
    id: "n1",
    level: "info",
    title: "タイトル",
    body: null,
    createdAt: 1_700_000_000_000,
    sticky: false,
    dismissible: true,
    ...over,
  };
}

describe("visibleToasts", () => {
  it("sticky is shown while not hidden", () => {
    const list = [note({ id: "s", sticky: true })];
    expect(visibleToasts(list, new Set()).map((n) => n.id)).toEqual(["s"]);
  });
  it("sticky is hidden once closed", () => {
    const list = [note({ id: "s", sticky: true })];
    expect(visibleToasts(list, new Set(["s"]))).toEqual([]);
  });
  it("non-sticky is not shown when hidden", () => {
    const list = [note({ id: "t", sticky: false })];
    expect(visibleToasts(list, new Set(["t"]))).toEqual([]);
  });
  it("toast:false (e.g. errors with an ErrorDialog) does not toast", () => {
    const list = [note({ id: "e", level: "error", toast: false })];
    expect(visibleToasts(list, new Set())).toEqual([]);
  });
});

describe("toastTitleText", () => {
  it.each([
    ["⚠️ エディタを起動できません", "エディタを起動できません"],
    [
      "🆕 新しいバージョン 1.2.3 が利用できます",
      "新しいバージョン 1.2.3 が利用できます",
    ],
    ["✅ 完了 repo-a", "完了 repo-a"],
    ["internal", "internal"],
    ["PTY 🙂 inside", "PTY 🙂 inside"],
    ["👍🏽 ok", "ok"],
    ["© 2026 notice", "© 2026 notice"],
    ["⚠️", "⚠️"],
  ])("drops the leading emoji from %j", (title, expected) => {
    expect(toastTitleText(title)).toBe(expected);
  });
});

describe("Toaster", () => {
  it("shows a server title without its leading emoji", () => {
    render(
      <Toaster
        notifications={[note({ title: "⚠️ エディタを起動できません" })]}
      />,
    );
    expect(document.querySelector(".toast-title")?.textContent).toBe(
      "エディタを起動できません",
    );
  });

  it("renders nothing when there are zero notifications", () => {
    const { container } = render(<Toaster notifications={[]} />);
    expect(container.querySelector(".toaster")).toBeNull();
  });

  it("a sticky toast is shown and disappears in place via the close button", () => {
    render(
      <Toaster notifications={[note({ title: "再起動して", sticky: true })]} />,
    );
    expect(screen.getByText("再起動して")).toBeTruthy();
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
      expect(screen.queryByRole("button", { name: "閉じる" })).toBeNull();
      expect(
        screen
          .getByText("再起動して")
          .closest(".toast")
          ?.getAttribute("data-motion"),
      ).toBe("exiting");
      act(() => {
        vi.advanceTimersByTime(TOAST_EXIT_MS);
      });
      expect(screen.queryByText("再起動して")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a non-sticky toast disappears in place via the close button", () => {
    render(<Toaster notifications={[note({ title: "一時通知" })]} />);
    expect(screen.getByText("一時通知")).toBeTruthy();
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
      act(() => {
        vi.advanceTimersByTime(TOAST_EXIT_MS);
      });
      expect(screen.queryByText("一時通知")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a new toast slides in and settles", () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(<Toaster notifications={[]} />);
      rerender(<Toaster notifications={[note({ title: "新着" })]} />);
      const toast = screen.getByText("新着").closest(".toast");
      expect(toast?.getAttribute("data-motion")).toBe("entering");
      act(() => {
        vi.advanceTimersByTime(TOAST_ENTER_MS);
      });
      expect(toast?.hasAttribute("data-motion")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("non-sticky auto-dismisses after autoHideMs elapses", () => {
    vi.useFakeTimers();
    try {
      render(
        <Toaster
          notifications={[note({ title: "自動消灯" })]}
          autoHideMs={100}
        />,
      );
      expect(screen.getByText("自動消灯")).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(150);
      });
      act(() => {
        vi.advanceTimersByTime(TOAST_EXIT_MS);
      });
      expect(screen.queryByText("自動消灯")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
