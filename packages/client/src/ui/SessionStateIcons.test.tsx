// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import type { CockpitTerminalInfo } from "@zashiki/shared";
import { afterEach, describe, expect, it } from "vitest";

import { NAMED_ICONS, NamedIcon, StateIcon } from "./SessionStateIcons.js";

afterEach(cleanup);

const base: CockpitTerminalInfo = {
  cockpitTerminalId: "@1",
  name: "repo",
  org: "org",
  repo: "repo",
  state: "idle",
  title: null,
  active: false,
};

function glyphOf(session: CockpitTerminalInfo, fresh = false): string {
  const { container } = render(<StateIcon session={session} fresh={fresh} />);
  return container.querySelector(".state-stack-glyph")?.textContent ?? "";
}

describe("StateIcon", () => {
  it("shows the API-error glyph for an idle session whose turn ended on an API error", () => {
    expect(glyphOf({ ...base, apiError: true })).toBe("cloud_off");
  });

  it("keeps the API-error glyph over the new-session glyph", () => {
    expect(glyphOf({ ...base, apiError: true }, true)).toBe("cloud_off");
  });

  it("lets a running session keep its live glyph despite a stale API error", () => {
    expect(glyphOf({ ...base, state: "running", apiError: true })).toBe(
      "progress_activity",
    );
  });

  it("lets an open Claude Code menu win over the API error", () => {
    expect(glyphOf({ ...base, menuOpen: true, apiError: true })).toBe(
      "settings",
    );
  });

  it("spins the running glyph while the terminal starts up", () => {
    const starting: CockpitTerminalInfo = {
      ...base,
      state: "starting",
      startupStep: "shell",
    };
    const { container } = render(<StateIcon session={starting} fresh />);
    const glyph = container.querySelector(".state-stack-glyph");
    expect(glyph?.textContent).toBe("progress_activity");
    expect(glyph?.classList.contains("state-running")).toBe(true);
  });

  it("shows the plain idle glyph without the flag", () => {
    expect(glyphOf(base)).toBe("check");
  });
});

describe("NamedIcon", () => {
  function iconOf(name: string) {
    const { container } = render(<NamedIcon name={name} />);
    return container.querySelector(".material-symbols-outlined");
  }

  it("draws a state with the same glyph and state class as the session list", () => {
    const watching = iconOf("watching");
    expect(watching?.textContent).toBe("visibility");
    expect(watching?.className).toContain("state-stack-glyph");
    expect(watching?.className).toContain("state-watching");
  });

  it("draws the states that override the lifecycle glyph", () => {
    expect(iconOf("fresh")?.textContent).toBe("start");
    expect(iconOf("menu")?.textContent).toBe("settings");
    expect(iconOf("api_error")?.textContent).toBe("cloud_off");
  });

  it("draws the usage-limit badge on its own, not overlaid", () => {
    const badge = iconOf("limited");
    expect(badge?.textContent).toBe("error");
    expect(badge?.className).toContain("state-limited-badge");
  });

  it("draws an activity chip with its colour class and no count", () => {
    const { container } = render(<NamedIcon name="shell_stalled" />);
    const chip = container.querySelector(".session-activity");
    expect(chip?.className).toContain("session-activity-stalled");
    expect(chip?.textContent).toBe("terminal");
  });

  it("renders nothing for a name it does not know", () => {
    const { container } = render(<NamedIcon name="nope" />);
    expect(container.innerHTML).toBe("");
  });

  it("covers every state, the badge, and every chip", () => {
    expect(Object.keys(NAMED_ICONS).sort()).toEqual(
      [
        "waiting_input",
        "running",
        "idle",
        "watching",
        "starting",
        "no_claude",
        "exited",
        "unknown",
        "fresh",
        "menu",
        "api_error",
        "limited",
        "agent",
        "shell",
        "shell_stalled",
        "monitor",
        "mcp",
        "vitest",
      ].sort(),
    );
  });
});
