// @vitest-environment jsdom
import type { Terminal } from "@xterm/xterm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadWebglRenderer } from "./xterm-webgl.js";

const addon = vi.hoisted(() => ({
  clearTextureAtlas: vi.fn(),
  dispose: vi.fn(),
  loseContext: () => {},
}));

vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    clearTextureAtlas = addon.clearTextureAtlas;
    dispose = addon.dispose;
    onContextLoss(listener: () => void): void {
      addon.loseContext = listener;
    }
  },
}));

const order: string[] = [];

/** A terminal whose addon adds its canvas and its own restore handler on load, as xterm's does. */
function fakeTerminal(): { term: Terminal; canvas: HTMLCanvasElement } {
  const element = document.createElement("div");
  const canvas = document.createElement("canvas");
  const loadAddon = (): void => {
    canvas.addEventListener("webglcontextrestored", () => order.push("xterm"));
    element.append(canvas);
  };
  return { term: { element, loadAddon } as unknown as Terminal, canvas };
}

describe("loadWebglRenderer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    order.length = 0;
    addon.clearTextureAtlas.mockImplementation(() => order.push("clear"));
  });

  it("draws the glyphs anew when the context is restored, after xterm has reinitialized", () => {
    const { term, canvas } = fakeTerminal();
    loadWebglRenderer(term, () => {});
    expect(addon.clearTextureAtlas).not.toHaveBeenCalled();

    canvas.dispatchEvent(new Event("webglcontextrestored"));

    expect(order).toEqual(["xterm", "clear"]);
  });

  it("disposes itself when the context is lost for good", () => {
    const onContextLoss = vi.fn();
    loadWebglRenderer(fakeTerminal().term, onContextLoss);

    addon.loseContext();

    expect(addon.dispose).toHaveBeenCalledOnce();
    expect(onContextLoss).toHaveBeenCalledOnce();
  });
});
