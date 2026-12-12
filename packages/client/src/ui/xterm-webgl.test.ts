// @vitest-environment jsdom
import type { ITerminalAddon, Terminal } from "@xterm/xterm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TERMINAL_FONT_FAMILY } from "./terminal-options.js";

vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    activate(term: Terminal): void {
      term.element?.append(document.createElement("canvas"));
    }
    dispose(): void {}
    onContextLoss(): void {}
  },
}));

function fakeTerminal() {
  const element = document.createElement("div");
  const addons: ITerminalAddon[] = [];
  const term = {
    element,
    options: { fontFamily: TERMINAL_FONT_FAMILY },
    loadAddon(addon: ITerminalAddon): void {
      addons.push(addon);
      addon.activate(term as unknown as Terminal);
    },
    dispose(): void {
      for (const addon of addons) addon.dispose();
    },
  };
  return {
    term: term as unknown as Terminal,
    restoreContext: () =>
      element
        .querySelector("canvas")
        ?.dispatchEvent(new Event("webglcontextrestored")),
  };
}

describe("loadWebglRenderer", () => {
  let load: (term: Terminal) => void;

  beforeEach(async () => {
    vi.resetModules();
    const { loadWebglRenderer } = await import("./xterm-webgl.js");
    load = (term) => void loadWebglRenderer(term, () => {});
  });

  it("leaves the font alone while no context has been restored", () => {
    const { term } = fakeTerminal();
    load(term);
    expect(term.options.fontFamily).toBe(TERMINAL_FONT_FAMILY);
  });

  it("moves every terminal to one new atlas each time a context is restored", () => {
    const a = fakeTerminal();
    const b = fakeTerminal();
    load(a.term);
    load(b.term);

    a.restoreContext();
    const first = a.term.options.fontFamily;
    expect(first?.startsWith(`${TERMINAL_FONT_FAMILY},`)).toBe(true);
    expect(b.term.options.fontFamily).toBe(first);

    b.restoreContext();
    expect(a.term.options.fontFamily).not.toBe(first);
    expect(b.term.options.fontFamily).toBe(a.term.options.fontFamily);
  });

  it("starts a terminal loaded after a restore on the new atlas", () => {
    const a = fakeTerminal();
    load(a.term);
    a.restoreContext();

    const b = fakeTerminal();
    load(b.term);
    expect(b.term.options.fontFamily).toBe(a.term.options.fontFamily);
  });

  it("leaves a disposed terminal alone", () => {
    const a = fakeTerminal();
    const b = fakeTerminal();
    load(a.term);
    load(b.term);
    b.term.dispose();

    a.restoreContext();
    expect(b.term.options.fontFamily).toBe(TERMINAL_FONT_FAMILY);
  });
});
