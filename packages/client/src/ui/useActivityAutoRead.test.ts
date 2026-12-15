// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { type Notification, notifyNotification } from "@zashiki/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { announceWindowFocus } from "../lib/viewed-terminals.js";
import { useActivityAutoRead } from "./useActivityAutoRead.js";
import { useSeenNotifications } from "./useSeenNotifications.js";

const old = notifyNotification("old", "done", "@1", "api", 1);
const waiting = notifyNotification("waiting", "waiting", "@1", "api", 2);
const agent = notifyNotification("agent", "subagent_end", "@1", "api", 3);
const other = notifyNotification("other", "done", "@2", "web", 4);
const all = [other, agent, waiting, old];

function setup(initial: {
  notifications: Notification[];
  selected: string | null;
}) {
  return renderHook(
    ({ notifications, selected }) => {
      const { seenIds, markRead } = useSeenNotifications(
        notifications,
        true,
        null,
      );
      const { readToastEntry } = useActivityAutoRead({
        notifications,
        seenIds,
        selectedCockpitTerminalId: selected,
        markRead,
      });
      return { seenIds, readToastEntry };
    },
    { initialProps: initial },
  );
}

describe("useActivityAutoRead", () => {
  beforeEach(() => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reads every entry of a terminal selected directly, and no other terminal's", () => {
    const { result, rerender } = setup({ notifications: all, selected: null });
    expect(result.current.seenIds).toEqual([]);
    rerender({ notifications: all, selected: "@1" });
    expect([...result.current.seenIds].sort()).toEqual([
      "agent",
      "old",
      "waiting",
    ]);
  });

  it("reads only the entry behind a clicked toast, also after later syncs", () => {
    const { result, rerender } = setup({ notifications: all, selected: null });
    act(() =>
      result.current.readToastEntry({
        cockpitTerminalId: "@1",
        kind: "waiting",
      }),
    );
    rerender({ notifications: all, selected: "@1" });
    expect(result.current.seenIds).toEqual(["waiting"]);

    const next = notifyNotification("next", "done", "@1", "api", 5);
    rerender({ notifications: [next, ...all], selected: "@1" });
    expect(result.current.seenIds).toEqual(["waiting", "next"]);

    rerender({ notifications: [next, ...all], selected: "@2" });
    rerender({ notifications: [next, ...all], selected: "@1" });
    expect(result.current.seenIds).toHaveLength(5);
  });

  it("leaves entries unread in the background and reads them on return", () => {
    vi.mocked(document.hasFocus).mockReturnValue(false);
    const { result } = setup({ notifications: all, selected: "@2" });
    expect(result.current.seenIds).toEqual([]);
    vi.mocked(document.hasFocus).mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current.seenIds).toEqual(["other"]);
  });

  it("reads a focused pop-out's own entries, not those of the terminal selected in the main window", async () => {
    vi.mocked(document.hasFocus).mockReturnValue(false);
    const { result } = setup({ notifications: all, selected: "@1" });
    vi.mocked(document.hasFocus).mockReturnValueOnce(true);
    const closePopOut = announceWindowFocus("@2");
    await waitFor(() => expect(result.current.seenIds).toEqual(["other"]));
    closePopOut();
  });
});

describe("useSeenNotifications", () => {
  it("keeps the stored read ids until the first list arrives, then drops the gone ones", () => {
    const data = new Map([
      ["zk.notifications.seen", JSON.stringify(["old", "gone"])],
    ]);
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
    const { result, rerender } = renderHook(
      ({ list, synced }) => useSeenNotifications(list, synced, storage),
      { initialProps: { list: [] as Notification[], synced: false } },
    );
    expect(result.current.seenIds).toEqual(["old", "gone"]);
    rerender({ list: all, synced: true });
    expect(result.current.seenIds).toEqual(["old"]);
    // A fixed-id notification that clears and comes back must be unread again.
    rerender({ list: [], synced: true });
    expect(result.current.seenIds).toEqual([]);
  });
});
