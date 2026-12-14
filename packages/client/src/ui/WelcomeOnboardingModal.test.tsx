// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import en from "../i18n/locales/en.json";
import ja from "../i18n/locales/ja.json";
import { WelcomeOnboardingModal } from "./WelcomeOnboardingModal.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SLIDE_TITLES = [
  "zashikiへようこそ",
  "待ちになったら通知",
  "使用率メーター",
  "1画面で答える",
  "バックグラウンドタスク",
  "セッションの統計",
  "ビューア",
  "セッションのリンク",
  "貼り付けのプレビュー",
];

function renderTour() {
  const onStart = vi.fn();
  const onSkip = vi.fn();
  const view = render(
    <WelcomeOnboardingModal onStart={onStart} onSkip={onSkip} />,
  );
  return { ...view, onStart, onSkip };
}

function currentTitle(): string | null {
  return screen.getByRole("heading", { level: 2 }).textContent;
}

function stubReducedMotion(reduce: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: reduce && query === "(prefers-reduced-motion: reduce)",
        media: query,
      }) as MediaQueryList,
  );
}

describe("WelcomeOnboardingModal", () => {
  it("opens on the welcome slide with its line, Close tour, and Next", () => {
    renderTour();
    expect(currentTitle()).toBe("zashikiへようこそ");
    expect(
      screen.getByText(
        "すべてのセッションを見守り、あなたを待っているものを光らせます。",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "案内を閉じる" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "次へ" })).toBeTruthy();
  });

  it("walks the nine slides in order with Next, ending on Get started", () => {
    const { onStart } = renderTour();
    for (const [i, title] of SLIDE_TITLES.entries()) {
      expect(currentTitle()).toBe(title);
      if (i < SLIDE_TITLES.length - 1) {
        fireEvent.click(screen.getByRole("button", { name: "次へ" }));
      }
    }
    expect(screen.queryByRole("button", { name: "次へ" })).toBeNull();
    expect(screen.getByRole("button", { name: "案内を閉じる" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "はじめる" }));
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it("moves between slides with the left and right arrow keys", () => {
    const { onStart } = renderTour();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowLeft" });
    expect(currentTitle()).toBe(SLIDE_TITLES[0]);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowRight" });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowRight" });
    expect(currentTitle()).toBe(SLIDE_TITLES[2]);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowLeft" });
    expect(currentTitle()).toBe(SLIDE_TITLES[1]);
    for (let i = 0; i < 20; i++) {
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowRight" });
    }
    expect(currentTitle()).toBe(SLIDE_TITLES[8]);
    expect(onStart).not.toHaveBeenCalled();
  });

  it("ignores arrow keys with a modifier or from outside the tour", () => {
    renderTour();
    fireEvent.keyDown(screen.getByRole("dialog"), {
      key: "ArrowRight",
      metaKey: true,
    });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(currentTitle()).toBe(SLIDE_TITLES[0]);
  });

  it("jumps to a slide from its step dot and marks the current one", () => {
    renderTour();
    const dots = screen.getAllByRole("button", { name: /枚目を表示$/ });
    expect(dots).toHaveLength(9);
    expect(dots[0]?.getAttribute("aria-current")).toBe("step");
    fireEvent.click(screen.getByRole("button", { name: "5枚目を表示" }));
    expect(currentTitle()).toBe(SLIDE_TITLES[4]);
    expect(
      screen
        .getByRole("button", { name: "5枚目を表示" })
        .getAttribute("aria-current"),
    ).toBe("step");
    expect(dots[0]?.hasAttribute("aria-current")).toBe(false);
  });

  it("closes the tour from Close tour, Escape, and a backdrop click", () => {
    const { onSkip, onStart, container } = renderTour();
    fireEvent.click(screen.getByRole("button", { name: "案内を閉じる" }));
    expect(onSkip).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onSkip).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("dialog"));
    expect(onSkip).toHaveBeenCalledTimes(2);
    const backdrop = container.querySelector(
      ".onboarding-backdrop",
    ) as HTMLElement;
    fireEvent.mouseDown(screen.getByRole("dialog"));
    fireEvent.click(backdrop);
    expect(onSkip).toHaveBeenCalledTimes(2);
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    expect(onSkip).toHaveBeenCalledTimes(3);
    expect(onStart).not.toHaveBeenCalled();
  });

  it("plays only the current slide's clip, muted and looping", () => {
    stubReducedMotion(false);
    const { container } = renderTour();
    const videos = () => container.querySelectorAll("video");
    expect(videos()).toHaveLength(1);
    const first = videos()[0] as HTMLVideoElement;
    expect(first.getAttribute("src")).toContain("1-spot-the-waiting-session");
    expect(first.getAttribute("poster")).toContain(
      "1-spot-the-waiting-session",
    );
    expect(first.muted).toBe(true);
    expect(first.loop).toBe(true);
    expect(first.autoplay).toBe(true);
    expect(first.hasAttribute("playsinline")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "次へ" }));
    expect(videos()).toHaveLength(1);
    expect(videos()[0]?.getAttribute("src")).toContain("2-get-pinged");
  });

  it("shows the still poster instead of playing when motion is reduced", () => {
    stubReducedMotion(true);
    const { container } = renderTour();
    expect(container.querySelector("video")).toBeNull();
    expect(
      container.querySelector("img.onboarding-clip-media")?.getAttribute("src"),
    ).toContain("1-spot-the-waiting-session");
  });
});

const EMOJI = /\p{Extended_Pictographic}/u;

function collectStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object") {
    return Object.values(value).flatMap(collectStrings);
  }
  return [];
}

describe("onboarding strings", () => {
  it.each([
    ["ja", ja],
    ["en", en],
  ])("has no emoji in the %s tour or connection step", (_, locale) => {
    const strings = collectStrings([locale.onboarding, locale.firstRun]);
    expect(strings.length).toBeGreaterThan(0);
    expect(strings.filter((s) => EMOJI.test(s))).toEqual([]);
  });
});
