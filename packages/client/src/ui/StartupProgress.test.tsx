// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import type { StartupStep } from "@zashiki/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MOTION_MS } from "./motion.js";
import { StartupLine } from "./StartupProgress.js";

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
