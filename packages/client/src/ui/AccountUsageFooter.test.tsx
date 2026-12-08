// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { UsageLimits } from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountUsageFooter } from "./AccountUsageFooter.js";

afterEach(cleanup);

const LIMITS: UsageLimits = {
  fiveHour: { usedPercent: 20 },
  week: { usedPercent: 40 },
};

describe("AccountUsageFooter", () => {
  it("shows only a clickable icon while opted out and opens the modal on click", () => {
    const onRequestEnable = vi.fn();
    const { container } = render(
      <AccountUsageFooter
        limits={LIMITS}
        enabled={false}
        onRequestEnable={onRequestEnable}
      />,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(onRequestEnable).toHaveBeenCalledOnce();
    // No usage cells while opted out.
    expect(container.querySelectorAll(".ss-group")).toHaveLength(0);
  });

  it("renders the two usage cells and falls back to the used-percent meter when no reset is known", () => {
    const { container } = render(
      <AccountUsageFooter
        limits={LIMITS}
        enabled
        onRequestEnable={() => undefined}
      />,
    );
    expect(container.querySelectorAll(".ss-group")).toHaveLength(2);
    const fills = container.querySelectorAll<HTMLElement>(
      ".account-usage-meter-fill",
    );
    expect(fills).toHaveLength(2);
    const [sessionFill, weekFill] = fills;
    expect(sessionFill?.style.width).toBe("20%");
    expect(weekFill?.style.width).toBe("40%");
  });

  it("sizes each meter to the used percent, not to the time left in the window", () => {
    const now = Date.now();
    const { container } = render(
      <AccountUsageFooter
        limits={{
          fiveHour: { usedPercent: 20, resetsAt: now + 2 * 60 * 60_000 },
          week: { usedPercent: 80, resetsAt: now + 86_400_000 },
        }}
        enabled
        onRequestEnable={() => undefined}
      />,
    );
    const fills = container.querySelectorAll<HTMLElement>(
      ".account-usage-meter-fill",
    );
    expect([...fills].map((f) => f.style.width)).toEqual(["20%", "80%"]);
  });

  it("shows no toggle icon while opted in", () => {
    render(
      <AccountUsageFooter
        limits={LIMITS}
        enabled
        onRequestEnable={() => undefined}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("hides a window that has no reading", () => {
    const { container } = render(
      <AccountUsageFooter
        limits={{ week: { usedPercent: 80 } }}
        enabled
        onRequestEnable={() => undefined}
      />,
    );
    const captions = [...container.querySelectorAll(".ss-cap")].map(
      (c) => c.textContent,
    );
    expect(captions).toEqual(["今週"]);
    expect(container.querySelectorAll(".account-usage-meter")).toHaveLength(1);
    expect(container.textContent).not.toContain("–");
  });

  it("renders nothing while no window has a reading", () => {
    const { container } = render(
      <AccountUsageFooter
        limits={null}
        enabled
        onRequestEnable={() => undefined}
      />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("puts each caption before its value", () => {
    const { container } = render(
      <AccountUsageFooter
        limits={LIMITS}
        enabled
        onRequestEnable={() => undefined}
      />,
    );
    const firstChildren = [...container.querySelectorAll(".ss-val")].map(
      (v) => v.firstElementChild?.textContent,
    );
    expect(firstChildren).toEqual(["現在のセッション", "今週"]);
  });

  it("reserves each cell's width for its longest reading so the value doesn't jitter as it ticks", () => {
    const now = Date.now();
    const { container } = render(
      <AccountUsageFooter
        limits={{
          fiveHour: { usedPercent: 20, resetsAt: now + 60 * 60_000 },
          week: { usedPercent: 40, resetsAt: now + 3 * 86_400_000 },
        }}
        enabled
        onRequestEnable={() => undefined}
      />,
    );
    const sizers = container.querySelectorAll(".account-usage-value-sizer");
    expect([...sizers].map((s) => s.textContent)).toEqual([
      "100% · 残り5h 00m",
      "100% · 残り7d 00h 00m 00s",
    ]);
  });

  it("appends the local reset time to the tooltip when the reset is known", () => {
    const resetsAt = Date.now() + 2 * 3_600_000;
    const { container } = render(
      <AccountUsageFooter
        limits={{ fiveHour: { usedPercent: 20, resetsAt } }}
        enabled
        onRequestEnable={() => undefined}
      />,
    );
    const clock = new Intl.DateTimeFormat(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    }).format(resetsAt);
    const label = container
      .querySelector(".ss-group")
      ?.getAttribute("aria-label");
    expect(label).toContain(clock);
  });

  it("shows the time left until the reset", () => {
    const now = Date.now();
    const { container } = render(
      <AccountUsageFooter
        limits={{
          fiveHour: { usedPercent: 20, resetsAt: now + 90 * 60_000 + 30_000 },
        }}
        enabled
        onRequestEnable={() => undefined}
      />,
    );
    expect(
      container.querySelector(".account-usage-value-live")?.textContent,
    ).toBe("20% · 残り1h 30m");
  });
});
