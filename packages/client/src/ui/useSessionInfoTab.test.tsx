// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  availableSessionInfoTabs,
  useSessionInfoTab,
} from "./useSessionInfoTab.js";

afterEach(cleanup);

describe("useSessionInfoTab", () => {
  it("opens on the tab asked for, switches tabs, and closes", () => {
    const { result } = renderHook(() => useSessionInfoTab("t1"));
    expect(result.current.tab).toBeNull();
    act(() => result.current.show("commits"));
    expect(result.current.tab).toBe("commits");
    act(() => result.current.show("links"));
    expect(result.current.tab).toBe("links");
    act(() => result.current.hide());
    expect(result.current.tab).toBeNull();
  });

  it("stays open on its tab across Cockpit Terminals", () => {
    const { result, rerender } = renderHook(({ id }) => useSessionInfoTab(id), {
      initialProps: { id: "t1" },
    });
    act(() => result.current.show("timeline"));
    rerender({ id: "t2" });
    expect(result.current.tab).toBe("timeline");
  });

  it("closes for good once no Cockpit Terminal is active", () => {
    const { result, rerender } = renderHook(
      ({ id }: { id: string | null }) => useSessionInfoTab(id),
      { initialProps: { id: "t1" as string | null } },
    );
    act(() => result.current.show("stats"));
    rerender({ id: null });
    expect(result.current.tab).toBeNull();
    rerender({ id: "t1" });
    expect(result.current.tab).toBeNull();
  });
});

describe("availableSessionInfoTabs", () => {
  it("offers every tab in toolbar order when the API can load them", () => {
    expect(availableSessionInfoTabs(true)).toEqual([
      "links",
      "images",
      "pastedTexts",
      "commits",
      "stats",
      "timeline",
    ]);
  });

  it("offers only links without the API", () => {
    expect(availableSessionInfoTabs(false)).toEqual(["links"]);
  });
});
