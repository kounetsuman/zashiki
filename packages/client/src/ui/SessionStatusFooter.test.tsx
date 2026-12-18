// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { SessionUsage } from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionStatusFooter } from "./SessionStatusFooter.js";

afterEach(cleanup);

const base: SessionUsage = {
  turnTokens: 1_200,
  sessionTokens: 3_400_000,
  subagentTokens: 0,
  turnStartedAt: 0,
  sessionStartedAt: 0,
};

describe("SessionStatusFooter", () => {
  it("renders compact tokens and flags the session total's severity", () => {
    render(<SessionStatusFooter usage={base} />);
    expect(screen.getByText("1.2k")).toBeTruthy();
    expect(screen.getByText("3.4M").className).toContain("ss-crit");
  });

  it("reports the tokens the session's subagents spent", () => {
    render(
      <SessionStatusFooter usage={{ ...base, subagentTokens: 2_100_000 }} />,
    );
    expect(screen.getByText("2.1M")).toBeTruthy();
  });

  it("renders the current model label", () => {
    render(<SessionStatusFooter usage={base} model="claude-opus-4-8" />);
    expect(screen.getByText("Opus 4.8")).toBeTruthy();
  });

  it("renders the model of a terminal that has no usage yet", () => {
    render(<SessionStatusFooter usage={null} model="claude-opus-5[1m]" />);
    expect(screen.getByText("Opus 5")).toBeTruthy();
  });

  it("dashes the model cell when the model is unknown", () => {
    render(<SessionStatusFooter usage={base} />);
    expect(screen.getAllByText("–").length).toBe(1);
  });

  it("renders live elapsed from the epoch anchors", () => {
    vi.useFakeTimers();
    vi.setSystemTime(90_000);
    try {
      render(<SessionStatusFooter usage={base} />);
      expect(screen.getAllByText("1m 30s").length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("totals before the last compaction", () => {
    const compacted: SessionUsage = {
      ...base,
      beforeCompaction: {
        sessionTokens: 120_600_000,
        subagentTokens: 84_600_000,
        elapsedMs: 60_000,
      },
    };

    it("offers nothing for a session that was never compacted", () => {
      render(<SessionStatusFooter usage={base} />);
      expect(screen.queryByRole("button", { name: /compact/ })).toBeNull();
    });

    it("keeps them behind a closed toggle by default", () => {
      render(<SessionStatusFooter usage={compacted} />);
      expect(
        screen
          .getByRole("button", { name: "compact 前の値を表示" })
          .getAttribute("aria-expanded"),
      ).toBe("false");
      expect(screen.queryByText("120.6M")).toBeNull();
    });

    it("shows them when open and reports clicks on the toggle", () => {
      const onToggle = vi.fn();
      render(
        <SessionStatusFooter
          usage={compacted}
          beforeCompactionOpen
          onToggleBeforeCompaction={onToggle}
        />,
      );
      expect(screen.getByText("120.6M")).toBeTruthy();
      expect(screen.getByText("84.6M")).toBeTruthy();
      expect(screen.getByText("1m 0s")).toBeTruthy();
      fireEvent.click(
        screen.getByRole("button", { name: "compact 前の値を隠す" }),
      );
      expect(onToggle).toHaveBeenCalledOnce();
    });
  });

  it("shows dashes for every cell before a transcript is readable", () => {
    render(<SessionStatusFooter usage={null} />);
    expect(screen.getAllByText("–").length).toBe(6);
  });

  it("tints the top border with the org accent color", () => {
    const { container } = render(
      <SessionStatusFooter usage={null} accentColor="#f5c2e7" />,
    );
    const footer = container.querySelector(".session-status") as HTMLElement;
    expect(footer.style.borderTopColor).toBe("rgb(245, 194, 231)");
  });

  it("leaves the top border untinted without an accent color", () => {
    const { container } = render(<SessionStatusFooter usage={null} />);
    const footer = container.querySelector(".session-status") as HTMLElement;
    expect(footer.style.borderTopColor).toBe("");
  });

  it("offers the Session Stats View only when it can be opened", () => {
    const onOpenStats = vi.fn();
    render(<SessionStatusFooter usage={null} onOpenStats={onOpenStats} />);
    fireEvent.click(screen.getByRole("button", { name: "セッションの統計" }));
    expect(onOpenStats).toHaveBeenCalledTimes(1);
    cleanup();
    render(<SessionStatusFooter usage={null} />);
    expect(
      screen.queryByRole("button", { name: "セッションの統計" }),
    ).toBeNull();
  });

  it("opens the links popover each time the nonce changes, not on mount", () => {
    const { container, rerender } = render(
      <SessionStatusFooter usage={null} openLinksNonce={3} />,
    );
    expect(container.querySelector(".footer-popover")).toBeNull();
    rerender(<SessionStatusFooter usage={null} openLinksNonce={4} />);
    expect(container.querySelector(".footer-popover")).not.toBeNull();
  });
});
