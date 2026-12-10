// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import type { ServerMessage } from "@zashiki/shared";
import { afterEach, describe, expect, it } from "vitest";

import type { ControlStatus } from "../ws/control.js";
import { useUpdateInProgress } from "./useUpdateInProgress.js";

afterEach(cleanup);

function makeControl() {
  const messageListeners = new Set<(m: ServerMessage) => void>();
  const statusListeners = new Set<(s: ControlStatus) => void>();
  return {
    emit(m: ServerMessage) {
      for (const fn of messageListeners) fn(m);
    },
    emitStatus(s: ControlStatus) {
      for (const fn of statusListeners) fn(s);
    },
    control: {
      onMessage(fn: (m: ServerMessage) => void): () => void {
        messageListeners.add(fn);
        return () => messageListeners.delete(fn);
      },
      onStatus(fn: (s: ControlStatus) => void): () => void {
        statusListeners.add(fn);
        return () => statusListeners.delete(fn);
      },
    },
  };
}

function renderHook(ctl: ReturnType<typeof makeControl>["control"]) {
  const seen: boolean[] = [];
  function Harness() {
    seen.push(useUpdateInProgress(ctl));
    return null;
  }
  render(<Harness />);
  return () => seen[seen.length - 1];
}

const status = (state: "running" | "relaunching" | "opened" | "failed") =>
  ({ t: "update.status", state, detail: null }) as ServerMessage;

describe("useUpdateInProgress", () => {
  it("is on from running/relaunching until the update reports how it ended", () => {
    const h = makeControl();
    const current = renderHook(h.control);
    expect(current()).toBe(false);

    act(() => h.emit(status("running")));
    expect(current()).toBe(true);
    act(() => h.emit(status("relaunching")));
    expect(current()).toBe(true);
    act(() => h.emit(status("failed")));
    expect(current()).toBe(false);
  });

  it("turns off when the connection comes back, since the server only broadcasts the outcome once", () => {
    const h = makeControl();
    const current = renderHook(h.control);
    act(() => h.emit(status("running")));

    act(() => h.emitStatus("closed"));
    expect(current()).toBe(true);
    act(() => h.emitStatus("open"));
    expect(current()).toBe(false);
  });
});
