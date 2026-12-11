// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { Terminal } from "@xterm/xterm";
import type {
  CockpitTerminalHistoryResponse,
  ConversationItem,
} from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useConversationHistory } from "./useConversationHistory.js";

afterEach(cleanup);

function terminalShowing(rows: string[]): { current: Terminal } {
  const lines = rows.map((text) => ({
    isWrapped: false,
    translateToString: () => text,
  }));
  const term = {
    buffer: {
      normal: { length: lines.length, getLine: (y: number) => lines[y] },
    },
    focus: vi.fn(),
  };
  return { current: term as unknown as Terminal };
}

const prompts = (...texts: string[]): ConversationItem[] =>
  texts.map((text) => ({ kind: "prompt", text }));

function apiServing(items: ConversationItem[]) {
  return {
    history: vi.fn(
      async (_id: string, page: { before?: number; limit?: number }) => {
        const end = Math.min(page.before ?? items.length, items.length);
        const start = Math.max(0, end - (page.limit ?? 50));
        const body: CockpitTerminalHistoryResponse = {
          items: items.slice(start, end),
          nextBefore: start > 0 ? start : null,
        };
        return body;
      },
    ),
  };
}

const RESUMED = ["Claude Code v2.1.0", "", "> third prompt", "", "⏺ ok"];

describe("useConversationHistory", () => {
  it("asks nothing of the server until told to look, then finds what is older than the terminal", async () => {
    const api = apiServing(
      prompts("first prompt", "second prompt", "third prompt"),
    );
    const { result } = renderHook(() =>
      useConversationHistory(api, "t1", terminalShowing(RESUMED)),
    );
    expect(api.history).not.toHaveBeenCalled();
    await act(async () => result.current.lookForOlder());
    expect(api.history).toHaveBeenCalledWith("t1", { limit: 200 });
    expect(result.current.conversation?.items.map((i) => i.text)).toEqual([
      "first prompt",
      "second prompt",
      "third prompt",
    ]);
    expect(result.current.conversation?.end).toBe(2);
  });

  it("does not ask again right away when nothing is older", async () => {
    const api = apiServing(prompts("third prompt"));
    const { result } = renderHook(() =>
      useConversationHistory(api, "t1", terminalShowing(RESUMED)),
    );
    await act(async () => result.current.lookForOlder());
    await act(async () => result.current.lookForOlder());
    expect(result.current.conversation).toBeNull();
    expect(api.history).toHaveBeenCalledTimes(1);
  });

  it("opens and closes, and drops the conversation when another terminal is shown", async () => {
    const api = apiServing(prompts("first prompt", "third prompt"));
    const term = terminalShowing(RESUMED);
    const { result, rerender } = renderHook(
      ({ id }) => useConversationHistory(api, id, term),
      { initialProps: { id: "t1" } },
    );
    await act(async () => result.current.lookForOlder());
    expect(result.current.shown).toBe(false);
    act(() => result.current.open());
    expect(result.current.shown).toBe(true);
    act(() => result.current.close());
    expect(result.current.shown).toBe(false);
    expect(term.current.focus).toHaveBeenCalled();

    act(() => result.current.open());
    rerender({ id: "t2" });
    expect(result.current.shown).toBe(false);
    expect(result.current.conversation).toBeNull();
  });

  it("forgets what it found, unless it is shown", async () => {
    const api = apiServing(prompts("first prompt", "third prompt"));
    const { result } = renderHook(() =>
      useConversationHistory(api, "t1", terminalShowing(RESUMED)),
    );
    await act(async () => result.current.lookForOlder());
    act(() => result.current.open());
    act(() => result.current.forget());
    expect(result.current.conversation).not.toBeNull();
    act(() => result.current.close());
    act(() => result.current.forget());
    expect(result.current.conversation).toBeNull();
  });
});
