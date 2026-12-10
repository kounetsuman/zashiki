// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import type { StartupStep } from "@zashiki/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MOTION_MS } from "./motion.js";
import { StartupCard, StartupLine } from "./StartupProgress.js";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function lineOf(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>(".startup-line");
}

describe("StartupLine", () => {
  it.each([
    ["shell", "1"],
    ["claude", "2"],
    ["connect", "3"],
  ] as const)("fills %s steps of three", (step: StartupStep, thirds) => {
    const { container } = render(<StartupLine step={step} />);
    expect(lineOf(container)?.style.getPropertyValue("--startup-thirds")).toBe(
      thirds,
    );
  });

  it("is not drawn for a terminal that is not starting", () => {
    const { container } = render(<StartupLine step={undefined} />);
    expect(lineOf(container)).toBeNull();
  });

  it("fades out at its last width once the step goes absent", () => {
    const { container, rerender } = render(<StartupLine step="connect" />);
    rerender(<StartupLine step={undefined} />);
    const line = lineOf(container);
    expect(line?.dataset.motion).toBe("exiting");
    expect(line?.style.getPropertyValue("--startup-thirds")).toBe("3");

    act(() => {
      vi.advanceTimersByTime(MOTION_MS);
    });
    expect(lineOf(container)).toBeNull();
  });
});

function stepStates(container: HTMLElement): (string | undefined)[] {
  return [...container.querySelectorAll<HTMLElement>(".startup-card-step")].map(
    (row) => row.dataset.status,
  );
}

describe("StartupCard", () => {
  it("lists the three steps in Japanese", () => {
    const { container } = render(
      <StartupCard cockpitTerminalId="a" step="shell" />,
    );
    expect(
      [...container.querySelectorAll(".startup-card-label")].map(
        (label) => label.textContent,
      ),
    ).toEqual(["シェルを起動", "claudeを起動", "セッションにつなぐ"]);
  });

  it.each([
    ["shell", ["active", "pending", "pending"]],
    ["claude", ["done", "active", "pending"]],
    ["connect", ["done", "done", "active"]],
  ] as const)("marks the steps around %s", (step: StartupStep, states) => {
    const { container } = render(
      <StartupCard cockpitTerminalId="a" step={step} />,
    );
    expect(stepStates(container)).toEqual(states);
  });

  it("is not shown over a terminal that is not starting", () => {
    const { container } = render(
      <StartupCard cockpitTerminalId="a" step={undefined} />,
    );
    expect(container.querySelector(".startup-card")).toBeNull();
  });

  it("fades away once the step goes absent, revealing the terminal", () => {
    const { container, rerender } = render(
      <StartupCard cockpitTerminalId="a" step="claude" />,
    );
    rerender(<StartupCard cockpitTerminalId="a" step={undefined} />);
    expect(
      container.querySelector<HTMLElement>(".startup-card-backdrop")?.dataset
        .motion,
    ).toBe("exiting");
    expect(stepStates(container)).toEqual(["done", "active", "pending"]);

    act(() => {
      vi.advanceTimersByTime(MOTION_MS);
    });
    expect(container.querySelector(".startup-card")).toBeNull();
  });

  it("does not carry one terminal's steps over to the next one shown", () => {
    const { container, rerender } = render(
      <StartupCard cockpitTerminalId="a" step="claude" />,
    );
    rerender(<StartupCard cockpitTerminalId="b" step={undefined} />);
    expect(container.querySelector(".startup-card")).toBeNull();
  });
});
